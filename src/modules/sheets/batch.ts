import {createHash} from 'node:crypto';
import {ConflictException} from '@nestjs/common';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath,SheetRequest} from '../classes/class.dto';
import {destinations,inspectDestination} from './destinations';
import type {Workbook} from './workbook';

type Course={id:string;grade:number;section:string;shift:string;level:string};
type Group={id:string;subjectId:string;subject:string;revision:number;courseIds:string[]};
type Link={classId:string;courseId:string;subjectId:string;tabId:number;tabTitle:string};
type Row={course:string;subject:string;title:string;status:string;link?:Link};

export function planBatch(file:Workbook,ordinal:number,groups:Group[],courses:Course[],saved:Link[]){
  const rows:Row[]=[];
  const seen=new Set<number>();
  for(const g of groups){
    for(const courseId of g.courseIds){
      const c=courses.find(x=>x.id===courseId);
      if(!c)continue;
      const course=c.grade+'º '+c.section+' · '+({morning:'Mañana',afternoon:'Tarde',night:'Noche'}[c.shift]??c.shift);
      const old=saved.find(l=>l.classId===g.id && l.courseId===courseId);
      const candidates=file.tabs.map(tab=>({tab,issue:inspectDestination(tab,c,g.subject,ordinal)}))
        .filter(t=>!['course','subject'].includes(t.issue));
      for(const t of candidates)seen.add(t.tab.tabId);
      const row:Row={course,subject:g.subject,title:candidates.map(t=>t.tab.title).join(', '),status:'missing'};
      rows.push(row);
      if(old){
        const match=candidates.find(t=>t.tab.tabId===old.tabId);
        row.title=old.tabTitle;
        row.status=match && !match.issue && old.subjectId===g.subjectId && match.tab.title===old.tabTitle?'linked':'review';
        continue;
      }
      if(candidates.length!==1){if(candidates.length)row.status='ambiguous';continue;}
      const {tab,issue}=candidates[0];
      row.status=issue || (saved.some(l=>l.tabId===tab.tabId)?'occupied':'pending');
      if(row.status==='pending')row.link={classId:g.id,subjectId:g.subjectId,courseId,tabId:tab.tabId,tabTitle:tab.title};
    }
  }
  const ids=rows.flatMap(r=>r.link?[r.link.tabId]:[]);
  for(const row of rows){
    if(row.link && ids.indexOf(row.link.tabId)!==ids.lastIndexOf(row.link.tabId)){
      row.status='ambiguous';delete row.link;
    }
  }
  for(const tab of file.tabs)if(!seen.has(tab.tabId)){
    rows.push({title:tab.title,course:'',subject:'',status:saved.some(l=>l.tabId===tab.tabId)?'review':'unmatched'});
  }
  return rows;
}

export async function batchDestinations(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,input:SheetRequest,file:Workbook){
  const base=await destinations(m,session,path);
  const fail=(code:string):never=>{throw new ConflictException({code});};
  if(base.revision!==input.revision || base.classRevision!==input.classRevision || input.choices.length)fail('stale');
  if(base.fileId && base.fileId!==file.id)fail('sharedFile');
  const scope={institutionId:path.id,academicYear:base.academicYear};
  const period=await m.periods.findOne({...scope,ordinal:base.ordinal}).session(session);
  if(!period)return fail('stale');
  if(await m.periods.exists({_id:{$ne:period._id},sheetFileId:file.id}).session(session))fail('usedFile');
  const saved:Link[]=(period.sheetDestinations??[]).map((d:Link)=>({classId:String(d.classId),courseId:String(d.courseId),
    subjectId:String(d.subjectId),tabId:d.tabId,tabTitle:d.tabTitle}));
  const courses:Course[]=(await m.courses.find({...scope,active:true}).sort({grade:1,section:1,shift:1}).session(session))
    .map(c=>({id:c.id,grade:c.grade,section:c.section,shift:c.shift,level:c.level}));
  const subjects=await m.subjects.find({institutionId:path.id,active:true}).session(session);
  const classes=await m.classes.find({...scope,'gradingTerms.periodId':period._id}).sort({_id:1}).session(session);
  const groups:Group[]=classes.flatMap(g=>{
    const subject=subjects.find(s=>s.id===String(g.subjectId));
    const courseIds=g.courseIds.map(String);
    if(!subject || !courseIds.every((id:string)=>courses.some(c=>c.id===id)))return [];
    return [{id:g.id,revision:g.revision,subjectId:subject.id,subject:subject.name,courseIds}];
  });
  const rows=planBatch(file,base.ordinal,groups,courses,saved);
  const stamp=createHash('sha256').update(JSON.stringify([file.id,file.name,period.id,base.revision,groups,rows])).digest('hex');
  const changes=rows.flatMap(r=>r.link?[r.link]:[]);
  const affected=groups.filter(g=>changes.some(l=>l.classId===g.id)).map(g=>({id:g.id,revision:g.revision,count:changes.filter(l=>l.classId===g.id).length}));
  if(!input.confirmed)return {view:{...base,batch:{name:file.name,stamp,rows:rows.map(r=>({course:r.course,subject:r.subject,title:r.title,status:r.status}))}},affected:[]};
  if(!changes.length || input.stamp!==stamp)fail('stale');
  for(const g of affected){
    const lock=await m.classes.updateOne({...scope,_id:g.id,revision:g.revision},{$inc:{revision:1}},{session});
    if(lock.matchedCount!==1)fail('stale');
  }
  const result=await m.periods.updateOne({_id:period._id,sheetRevision:base.revision || {$exists:false}},
    {$set:{sheetFileId:file.id,sheetFileName:file.name,sheetDestinations:[...saved,...changes]},$inc:{sheetRevision:1}},
    {session,runValidators:true});
  if(result.matchedCount!==1)fail('stale');
  return {view:{...await destinations(m,session,path),added:changes.length},affected};
}
