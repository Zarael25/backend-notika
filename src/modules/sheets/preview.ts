import {createHash} from 'node:crypto';
import {ConflictException} from '@nestjs/common';
import {GoogleAccessError} from '../classroom/courses';
import type {readGradebook} from '../classes/gradebook';
import {codePlan} from './codes';
import {planHeaders} from './headers';
import type {HeaderGrid} from './header-grid';

type Book=Awaited<ReturnType<typeof readGradebook>>;
type Grade=Book['students'][number]['cells'][number];
type Scope=Parameters<typeof planHeaders>[0];
type Cell={formattedValue?:string;userEnteredValue?:{numberValue?:number;stringValue?:string;formulaValue?:string};
  effectiveValue?:{errorValue?:unknown;numberValue?:number};effectiveFormat?:{numberFormat?:{type?:string}}};
type Grid=HeaderGrid & {sheetId:number;values:Cell[][]};
type Data={startRow?:number;startColumn?:number;rowData?:{values?:Cell[]}[]};
type Sheet={properties:{sheetId:number;title:string};merges?:Grid['merges'];data:Data[]};
const invalid=():never=>{throw new ConflictException({code:'incompletePreview'});};

// Fetch headers, identities and both grade bands together so row numbers refer to one snapshot.
export async function readSnapshot(token:string,fileId:string,links:Scope['links']):Promise<Grid[]>{
  const params=new URLSearchParams({fields:'spreadsheetId,sheets(properties(sheetId,title),merges,data(startRow,startColumn,rowData(values(formattedValue,userEnteredValue,effectiveValue(errorValue,numberValue),effectiveFormat(numberFormat)))))'});
  const ranges=['A1:T5','B6:C','G6:K','M6:S'];
  for(const link of links)for(const range of ranges)params.append('ranges',"'"+link.tabTitle.replaceAll("'","''")+"'!"+range);
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+fileId+'?'+params,{
    method:'GET',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(24000),redirect:'error',cache:'no-store'});
  if(!res.ok)throw new GoogleAccessError(res.status);
  const body=await res.json();
  if(body.spreadsheetId!==fileId || body.sheets?.length!==links.length)return invalid();
  return links.map(link=>{
    const sheet:Sheet=body.sheets.find((s:Sheet)=>s.properties.sheetId===link.tabId && s.properties.title===link.tabTitle);
    if(!sheet || sheet.data?.length!==ranges.length)return invalid();
    const values:Cell[][]=[[],[],[],[],[]];
    for(const col of [0,1,6,12]){
      const block=sheet.data.find(d=>(d.startColumn??0)===col && (d.startRow??0)===(col?5:0));
      if(!block)return invalid();
      block.rowData?.forEach((r,i)=>{
        const row=values[i+(col?5:0)]??=[];
        r.values?.forEach((v,j)=>row[col+j]=v);
      });
    }
    return {tabId:link.tabId,sheetId:link.tabId,title:link.tabTitle,values,merges:sheet.merges??[]};
  });
}

export function compareCell(g:Grade,cell:Cell|undefined,max:number,block:string){
  const value=cell?.userEnteredValue;
  const current=value?.numberValue??cell?.formattedValue??null;
  const proposal=g.draft??(g.draftStatus?null:g.published??null);
  const original=g.basis==='zero'?0:g.basis==='pendingDelivery'?null:g.original??null;
  const reason=g.source==='manual'?String(g.history?.[0]?.reason??'Corrección manual'):
    g.basis==='zero'?'Cero de Classroom registrado como 1':g.basis==='pendingDelivery'?'Pendiente de entrega registrado como 1':
    g.draftStatus?'Importación de Classroom':'Última nota publicada';
  const result=(status:string,detail:string)=>({status,detail,original,proposal,published:g.published??null,current,reason});
  if(g.localExcluded || g.status==='unassigned')return {...result('excluded',g.localExcluded?'Exclusión en Notika':'Actividad sin asignar'),proposal:null};
  if(g.status==='pendingGrade' || g.draftResult==='pendingGrade')return {...result('excluded','Pendiente de calificación'),proposal:null};
  if(g.status==='review')return result('conflict','Discrepancia en Notika');
  if(block)return result('conflict',block);
  if(g.status==='missing' || proposal===null)return result('excluded','Sin nota para proponer');
  if(!Number.isFinite(proposal) || proposal<1 || proposal>max)return result('conflict','Nota fuera de escala');
  if(g.draftStatus==='syncing')return result('conflict','Sincronización en curso');
  if(value?.formulaValue || cell?.effectiveValue?.errorValue || (value && value.numberValue==null) ||
    (!value && (cell?.effectiveValue || cell?.formattedValue)) ||
    ['DATE','TIME','DATE_TIME','PERCENT','CURRENCY'].includes(cell?.effectiveFormat?.numberFormat?.type??''))
    return result('conflict','Fórmula, texto o formato incompatible');
  if(current===proposal)return result('same','La nota coincide');
  if(!g.draftStatus)return result('conflict','Sheets difiere de la publicación y no hay borrador');
  if(g.published!=null && current!==g.published)return result('conflict','Sheets difiere de la última publicación');
  if(current==null)return result('create','Celda vacía');
  if(g.published==null)return result('conflict','Valor previo en Sheets sin publicación verificada');
  return result('change','La propuesta modifica la nota publicada');
}

export function syncPreview(scope:Scope,roster:Parameters<typeof codePlan>[0],book:Book,
  source:Parameters<typeof planHeaders>[1],grids:Grid[],baseline?:Map<string,number|null>){
  const headers=planHeaders(scope,source,grids);
  const identities=codePlan(roster,grids).rows;
  const activities=book.activities.map(a=>({code:a.code.replace(/^TP0*/,'P').replace(/^EX0*/,'E'),title:a.title,category:a.category}));
  const students=book.students.map(s=>{
    const targets=roster.targets.filter(t=>t.students.some(p=>p.studentCode===s.studentCode && p.enrolled));
    const target=targets.length===1?targets[0]:undefined;
    const grid=grids.find(g=>g.tabId===target?.tabId);
    const matches=identities.filter(r=>r.tabId===target?.tabId && r.code===s.studentCode && r.status==='linked');
    const row=matches.length===1?matches[0].row:0;
    const valid=row>=6 && grid?.values[row-1]?.[1]?.userEnteredValue?.stringValue===s.studentCode;
    const cells=book.activities.map((a,i)=>{
      const h=headers.rows.filter(r=>r.tab===target?.tabTitle && r.code===activities[i].code);
      const header=h.length===1?h[0]:undefined;
      const column=header?.column;
      const index=column?column.charCodeAt(0)-65:-1;
      const address=valid && column?column+row:'';
      const cell:Cell|undefined=address?grid?.values[row-1]?.[index]:undefined;
      const merged=grid?.merges.some(m=>(m.startRowIndex??0)<row && m.endRowIndex>=row &&
        (m.startColumnIndex??0)<=index && m.endColumnIndex>index);
      const block=!target?'Sin pestaña vinculada':!valid?'Revisar SIGLA y nombre':
        !column?'Sin columna válida':header?.status==='pending'?'Falta completar el encabezado':
        header?.status!=='same'?'Encabezado incompatible':merged?'Celda combinada':'';
      const grade=s.cells[i];
      const comparison=compareCell(grade,cell,a.max,block);
      const fingerprint=createHash('sha256').update(JSON.stringify([scope.classId,scope.ordinal,scope.fileId,
        target?.tabId,s.studentCode,s.seatId,a.id,a.code,a.max,header,address,grade.gradeId,grade.historyId,
        grade.draftRevision,grade.draft,grade.draftResult,grade.original,grade.published,baseline?.has(grade.gradeId!)?baseline.get(grade.gradeId!):comparison.current])).digest('hex');
      const approved=grade.draftStatus==='approved' && !!grade.approvalId && grade.approvalStamp===fingerprint &&
        !!grade.draftRevision && grade.draftRevision===grade.revision && !!address && comparison.proposal!=null &&
        ['create','change','same'].includes(comparison.status);
      const eligible=!approved && ['pending','approved'].includes(grade.draftStatus??'') &&
        !!grade.gradeId && !!grade.historyId && grade.draftRevision===grade.revision && !!grade.draftRevision &&
        !!address && comparison.proposal!=null && ['create','change','same'].includes(comparison.status);
      return {address,...comparison,verifyKey:grade.draftStatus==='syncing'?grade.approvalStamp:undefined,syncKey:approved?fingerprint:undefined,
        decision:grade.draftStatus==='syncing'?'syncing':grade.rejected?'rejected':approved?'approved':eligible?'pending':'',
        key:eligible?fingerprint:undefined,revision:grade.draftRevision};
    });
    return {name:s.displayName,studentCode:s.studentCode,parallel:s.parallel,tab:target?.tabTitle??'',cells};
  });
  return {fileId:scope.fileId,classId:scope.classId,ordinal:scope.ordinal,activities,students,headers:headers.rows};
}
