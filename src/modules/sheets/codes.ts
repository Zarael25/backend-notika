import {createHash} from 'node:crypto';
import {ConflictException} from '@nestjs/common';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath} from '../classes/class.dto';
import {readRoster} from '../classes/roster';
import {destinations,inspectDestination} from './destinations';
import {GoogleAccessError} from '../classroom/courses';

type Student={displayName:string;studentCode:string;single:boolean;enrolled:boolean};
type Target={tabId:number;tabTitle:string;courseId:string;students:Student[]};
type Cell={formattedValue?:string;userEnteredValue?:{stringValue?:string;formulaValue?:string};effectiveValue?:{errorValue?:unknown}};
type Grid={sheetId:number;title:string;values:Cell[][]};
type Row={tab:string;tabId:number;row:number;name:string;current:string;code:string;single:boolean;enrolled:boolean;status:string};
const normalize=(name:string)=>name.toUpperCase().normalize('NFD').replace(/[\u0300\u0301\u0302\u0308]/g,'').normalize('NFC').trim().replace(/\s+/g,' ');
const stale=():never=>{throw new ConflictException({code:'staleCodes'});};

export async function codeScope(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,owner:string){
  const base=await destinations(m,session,path);
  if(!base.fileId || !base.links.length)throw new ConflictException({code:'unlinked'});
  const targets:Target[]=[];
  for(const link of base.links){
    const single=new Set<string>();
    const roster=await readRoster(m,session,{...path,courseId:link.courseId},{id:owner,assistant:false},undefined,single);
    targets.push({tabId:link.tabId,tabTitle:link.tabTitle,courseId:link.courseId,
      students:roster.students.map(s=>({displayName:s.displayName,studentCode:s.studentCode,
        single:single.has(s.studentCode),enrolled:s.status==='enrolled'}))});
  }
  return {...base,fileId:base.fileId,targets};
}
type Scope=Awaited<ReturnType<typeof codeScope>>;

export function codePlan(scope:Scope,grids:Grid[]){
  const rows:Row[]=[];
  const counts=new Map<string,number>();
  for(const target of scope.targets){
    const grid=grids.find(g=>g.sheetId===target.tabId && g.title===target.tabTitle);
    const course=scope.courses.find(c=>c.id===target.courseId);
    if(!grid || !course)return stale();
    const headers=grid.values.slice(0,4).map(r=>r.map(c=>c.formattedValue??''));
    if(inspectDestination({tabId:grid.sheetId,title:grid.title,headers},course,scope.subject,scope.ordinal))return stale();
    const entries=grid.values.slice(5).map((r,i)=>({row:i+6,b:r[1],name:r[2]?.formattedValue?.trim()??'',current:r[1]?.formattedValue??''}))
      .filter(r=>r.name || r.current || r.b?.userEnteredValue);
    const names=entries.map(e=>normalize(e.name));
    for(const e of entries){
      const key=normalize(e.name);
      const matches=target.students.filter(s=>normalize(s.displayName)===key);
      const s=matches.length===1?matches[0]:undefined;
      const code=s?.studentCode??'';
      const current=e.current;
      if(current)counts.set(current.trim().toUpperCase(),(counts.get(current.trim().toUpperCase())??0)+1);
      const status=!key?'missingName':matches.length>1 || names.indexOf(key)!==names.lastIndexOf(key)?'ambiguous':
        !s?'unmatched':e.b?.userEnteredValue?.formulaValue || e.b?.effectiveValue?.errorValue?'protected':
        current===code?'linked':current || e.b?.userEnteredValue?'conflict':'pending';
      rows.push({tab:grid.title,tabId:grid.sheetId,row:e.row,name:e.name,current,code,single:!!s?.single,enrolled:!!s?.enrolled,status});
    }
    for(const s of target.students)if(!names.includes(normalize(s.displayName))){
      rows.push({tab:grid.title,tabId:grid.sheetId,row:0,name:s.displayName,current:'',code:s.studentCode,
        single:s.single,enrolled:s.enrolled,status:'missingRow'});
    }
  }
  for(const r of rows){
    if((counts.get(r.current.trim().toUpperCase())??0)>1 || (r.status==='pending' && counts.has(r.code)))r.status='duplicate';
    if(r.status==='pending' && rows.some(o=>o!==r && o.code===r.code))r.status='duplicate';
  }
  const stamp=createHash('sha256').update(JSON.stringify([scope.fileId,scope.classId,scope.ordinal,scope.revision,scope.classRevision,scope.targets,rows])).digest('hex');
  return {rows,stamp};
}

export async function readCodes(token:string,scope:Scope){
  const params=new URLSearchParams({fields:'spreadsheetId,sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(formattedValue,userEnteredValue,effectiveValue(errorValue)))))'});
  for(const t of scope.targets){
    const tab="'"+t.tabTitle.replaceAll("'","''")+"'!";
    params.append('ranges',tab+'A1:T4');
    params.append('ranges',tab+'B6:C');
  }
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+scope.fileId+'?'+params,{
    headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(20000),redirect:'error'});
  if(!res.ok)throw new GoogleAccessError(res.status);
  const body=await res.json();
  if(body.spreadsheetId!==scope.fileId)throw new Error('Invalid file');
  return body.sheets.map((sheet:{properties:{sheetId:number;title:string};data:{startRow?:number;startColumn?:number;rowData?:{values?:Cell[]}[]}[]})=>{
    const values:Cell[][]=[[],[],[],[],[]];
    const header=sheet.data.find(d=>!d.startRow && !d.startColumn);
    const rows=sheet.data.find(d=>d.startRow===5 && d.startColumn===1);
    if(!header || !rows)throw new Error('Incomplete sheet');
    header.rowData?.forEach((r,i)=>values[i]=r.values??[]);
    rows.rowData?.forEach(r=>values.push([{},...(r.values??[])]));
    return {...sheet.properties,values};
  }) as Grid[];
}

export async function writeCodes(token:string,fileId:string,rows:Row[]){
  const requests=rows.filter(r=>r.status==='pending').map(r=>{
    if(r.row<6 || r.current || !/^EST-\d+$/.test(r.code))return stale();
    return {updateCells:{start:{sheetId:r.tabId,rowIndex:r.row-1,columnIndex:1},
      rows:[{values:[{userEnteredValue:{stringValue:r.code}}]}],fields:'userEnteredValue'}};
  });
  if(!requests.length)return stale();
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+fileId+':batchUpdate',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({requests}),signal:AbortSignal.timeout(20000),redirect:'error'});
  if(!res.ok)throw new GoogleAccessError(res.status);
}

export function verifyCodes(before:Row[],after:Row[]){
  for(const r of before.filter(r=>r.status==='pending')){
    if(!after.some(a=>a.tabId===r.tabId && a.name===r.name && a.current===r.code && a.status==='linked'))
      throw new ConflictException({code:'unverified'});
  }
}
