import {ConflictException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath} from '../classes/class.dto';
import {deadline,type Work,type Topic} from '../classroom/work';
import {trimester} from '../classes/work';
import {destinations,inspectDestination} from './destinations';
import {headerPlan} from './sync-rules';
import type {Change,HeaderGrid} from './header-grid';

export async function headerScope(m:DatabaseService['models'],session:ClientSession,path:GradebookPath){
  const base=await destinations(m,session,path);
  const scope={institutionId:path.id,academicYear:base.academicYear};
  const group=await m.classes.findOne({...scope,_id:path.classId}).session(session);
  const period=await m.periods.findOne({...scope,ordinal:base.ordinal}).session(session);
  const school=await m.institutions.findOne({_id:path.id}).session(session);
  const term=group?.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===period?.id);
  if(!school || !period || !term || !group?.classroomCourseId || !base.fileId || !base.links.length)
    throw new ConflictException({code:'unlinked'});
  const activities=(await m.assessments.find({classId:group._id,periodId:period._id,active:true}).sort({code:1}).session(session))
    .map(a=>({id:a.id,code:a.code,externalId:a.externalId,title:a.title,
      category:term.categories.find((c:{categoryId:unknown;active:boolean})=>c.active && String(c.categoryId)===String(a.categoryId))?.code}));
  return {...base,fileId:base.fileId,course:group.classroomCourseId,timeZone:school.settings.timeZone,activities};
}

export function shortTitle(value:string){
  const title=value.trim().replace(/\s+/g,' ');
  return title.replace(/^(?:pr[aá]ctica|pr[aá]ctico|examen)\s*(?:n[.º°o]*\s*)?\d+\b[\s.:–-]*/i,'')
    .replace(/^\(async\)\s*/i,'').replace(/\s+\d{1,2}\/\d{1,2}\/\d{4}$/,'').trim() || title;
}

type Scope=Awaited<ReturnType<typeof headerScope>>;
type Entry={tab:string;column:string;code:string;source:string;title:string;date:string;currentDate:string;currentTitle:string;status:string};
export function planHeaders(scope:Scope,src:{works:Work[];topics:Topic[]},grids:HeaderGrid[]){
  const rows:Entry[]=[],changes:Change[]=[];
  const topics=src.topics.filter(t=>trimester(t.name)===scope.ordinal);
  for(const link of scope.links){
    const course=scope.courses.find(c=>c.id===link.courseId);
    const grid=grids.find(g=>g.tabId===link.tabId && g.title===link.tabTitle);
    if(!grid || !course)throw new ConflictException({code:'template'});
    const template=inspectDestination({...grid,headers:grid.values.slice(0,4).map(r=>r.map(c=>c.formattedValue??''))},course,scope.subject,scope.ordinal);
    for(const a of scope.activities){
      const work=src.works.find(w=>a.externalId==='classroom:'+scope.course+':'+w.id);
      const code=/^(TP|EX)(\d+)$/i.exec(a.code);
      const category=code?.[1].toUpperCase()==='TP'?'practice':'exam';
      const number=Number(code?.[2]);
      const date=work?deadline(work,scope.timeZone):null;
      const source=work?.title??a.title;
      const plan=headerPlan(category,number,shortTitle(source),date);
      const row:Entry={tab:grid.title,column:plan?.column??'',code:code?(category==='practice'?'P':'E')+number:a.code,
        source,title:plan?.title.value??'',date:date??'',currentTitle:'',currentDate:'',status:'capacity'};
      rows.push(row);
      if(!plan)continue;
      const col=plan.column.charCodeAt(0)-65;
      const d=grid.values[3]?.[col],t=grid.values[4]?.[col];
      row.currentDate=d?.formattedValue??'';row.currentTitle=t?.formattedValue??'';
      if(template){row.status='template';continue;}
      if(!work || topics.length!==1 || topics[0].topicId!==work.topicId || a.category!==category){
        row.status='source';continue;
      }
      if(scope.activities.filter(x=>x.code.toUpperCase().replace(/^([A-Z]+)0+/,'$1')===code![1].toUpperCase()+number).length!==1 ||
        grid.merges.some(m=>(m.startColumnIndex??0)<=col && m.endColumnIndex>col && (m.startRowIndex??0)<5 && m.endRowIndex>3)){
        row.status='ambiguous';continue;
      }
      const serial=date?Date.parse(date+'T00:00:00Z')/86400000+25569:0;
      const titleMatches=t?.userEnteredValue?.stringValue===row.title;
      const dateMatches=d?.userEnteredValue?.numberValue===serial;
      if((!titleMatches && (t?.userEnteredValue || row.currentTitle)) ||
         (date && ((!dateMatches && (d?.userEnteredValue || row.currentDate)) || d?.effectiveFormat?.numberFormat?.type!=='DATE'))){
        row.status='conflict';continue;
      }
      row.status='same';
      if(date && !dateMatches){changes.push({tabId:grid.tabId,column:plan.column,row:4,value:serial});row.status='pending';}
      if(!titleMatches){changes.push({tabId:grid.tabId,column:plan.column,row:5,value:row.title});row.status='pending';}
    }
  }
  const stamp=createHash('sha256').update(JSON.stringify([scope.fileId,scope.classId,scope.ordinal,scope.revision,scope.classRevision,
    scope.activities,scope.links,rows,changes])).digest('hex');
  return {rows,changes,stamp};
}

export function verifyHeaders(before:ReturnType<typeof planHeaders>,after:ReturnType<typeof planHeaders>){
  for(const r of before.rows.filter(r=>r.status==='pending')){
    if(!after.rows.some(a=>a.tab===r.tab && a.column===r.column && a.status==='same' && a.title===r.title && a.date===r.date &&
      (!a.date?a.currentDate===r.currentDate:!!a.currentDate) && a.currentTitle===a.title))
      throw new ConflictException({code:'unverified'});
  }
}
