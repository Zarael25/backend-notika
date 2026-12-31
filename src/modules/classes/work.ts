import {deadline} from '../classroom/work';
import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import type { Topic, Work } from '../classroom/work';
import type { ClassroomPath, WorkInput } from './class.dto';
import { annualSettings, type Limits } from './annual-limits';
import { requireCourseYear } from '../courses/course.rules';

export function trimester(name:string) {
  const text=name.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').trim().replace(/\s+/g,' ');
  const patterns=['1(?:er|ro|ero)?|primer(?:o)?|i','2(?:do|º)?|segundo|ii','3(?:er|ro|ero)?|tercer(?:o)?|iii'];
  return patterns.findIndex(x=>new RegExp('^(?:('+x+')[.º° ]*trimestre|trimestre[ :.-]+('+x+')[.º°]*)$').test(text))+1;
}

type Source={topics:Topic[];works:Work[]};
type Existing={archivedExternalId?:string;sourceMax?:number;externalId?:string;periodId:unknown;categoryId:unknown;code:string;maxScore:number;active:boolean};
type Term={id:string;practice:string;exam:string};
const external=(course:string,id:string)=>'classroom:'+course+':'+id;
export const canonical=(code:string)=>code.toUpperCase().replace(/^(TP|EX)0+(?=\d)/,'$1');

export function workPreview(course:string,source:Source,limits:Limits,terms:Term[],saved:Existing[],timeZone="America/La_Paz") {
  const topics=source.topics.map(t=>({...t,ordinal:trimester(t.name)}));
  const rows=source.works.map(w=>{
    const topic=topics.find(t=>t.topicId===w.topicId);
    const ordinal=topic?.ordinal ?? 0;
    const term=terms[ordinal-1];
    const archived=saved.some(a=>!a.active && a.archivedExternalId===external(course,w.id));
    const previous=saved.filter(a=>a.externalId===external(course,w.id));
    const existing=previous[0];
    const ids=w.individualStudentsOptions?.studentIds;
    const recipients=w.assigneeMode==='ALL_STUDENTS' ? null :
      w.assigneeMode==='INDIVIDUAL_STUDENTS' && Array.isArray(ids) && ids.every(id=>typeof id==='string' && id.trim()) &&
      ids.length===new Set(ids).size ? ids.length : 0;
    const max=w.maxPoints ?? 0;
    const category=existing && term && String(existing.categoryId)===term.practice ? 'practice' :
      existing && term && String(existing.categoryId)===term.exam ? 'exam' : undefined;
    const issue=archived?'Archivada en Notika. Restáurala desde Actividades.':!term ? 'Tema sin trimestre reconocido' :
      topics.filter(t=>t.ordinal===ordinal).length>1 ? 'Varios temas para el mismo trimestre' :
      !max ? 'Sin puntaje máximo' : max!==limits.practice && max!==limits.exam ? 'Escala fuera de la gestión' :
      recipients===0 ? 'Destinatarios sin verificar' :
      previous.length>1 || (existing && (!existing.active || !category || String(existing.periodId)!==term.id ||
        (existing.sourceMax??existing.maxScore)!==max && existing.maxScore!==max || limits[category]!==existing.maxScore)) ? 'Revisar actividad registrada' : '';
    const due=deadline(w,timeZone);
    return {id:w.id,title:w.title,ordinal,topic:topic?.name ?? 'Sin tema',max:existing?.maxScore??max,sourceMax:max,recipients,issue,
      due:due ? due.split('-').reverse().map(Number).join('/') : '',code:existing?.code ?? ''};
  });
  const taken=terms.map(term=>saved.filter(a=>a.active && String(a.periodId)===term.id).map(a=>canonical(a.code)));
  return {topics,rows,taken,limits:{practice:limits.practice,exam:limits.exam}};
}

export function prepareWork(course:string,view:ReturnType<typeof workPreview>,terms:Term[],input:WorkInput) {
  const term=terms[input.ordinal-1];
  if (!term || input.confirmed!==true || !input.items.length || new Set(input.items.map(i=>i.id)).size!==input.items.length)
    throw new ConflictException();
  const used=new Set(view.taken[input.ordinal-1]);
  return input.items.map(item=>{
    const row=view.rows.find(r=>r.id===item.id);
    const code=(item.category==='practice'?'TP':'EX')+String(item.number).padStart(2,'0');
    if (!row || row.ordinal!==input.ordinal || row.code || row.issue || view.limits[item.category]!==row.max ||
      !Number.isSafeInteger(item.number) || item.number<1 || used.has(canonical(code)) ||
      (row.recipients!==null && !item.reviewedRecipients)) throw new ConflictException();
    used.add(canonical(code));
    return {periodId:term.id,categoryId:term[item.category],externalId:external(course,row.id),
      title:row.title,maxScore:row.max,code,active:true};
  });
}

export async function classWork(m:DatabaseService['models'],session:ClientSession,path:ClassroomPath,
  course:string,source:Source,input?:WorkInput) {
  const scope={institutionId:path.id,academicYear:Number(path.year)};
  await requireCourseYear(m,session,path.id,scope.academicYear);
  const group=await m.classes.findOne({...scope,_id:path.classId,classroomCourseId:course}).session(session);
  if (!group || !await m.subjects.exists({_id:group.subjectId,institutionId:path.id,active:true}).session(session) ||
      await m.courses.countDocuments({...scope,_id:{$in:group.courseIds},active:true}).session(session)!==group.courseIds.length)
    throw new ConflictException();
  const {values}=await annualSettings(m,session,scope);
  if (values.mixed) throw new ConflictException();
  const periods=await m.periods.find(scope).sort({ordinal:1}).session(session);
  const terms:Term[]=periods.map(p=>{
    const term=group.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===String(p._id));
    function category(code:string) {
      const cat=term?.categories.find((c:{code:string;active:boolean})=>c.code===code && c.active);
      if (!cat) throw new ConflictException();
      return String(cat.categoryId);
    }
    return {id:String(p._id),practice:category('practice'),exam:category('exam')};
  });
  const saved=await m.assessments.find({classId:group._id}).sort({_id:1}).session(session);
  const school=await m.institutions.findOne({_id:path.id}).session(session);
  const view=workPreview(course,source,values,terms,saved,school?.settings.timeZone);
  const version=createHash('sha256').update(JSON.stringify([course,group.id,group.revision,terms,view,
    source.works.map(w=>w.individualStudentsOptions?.studentIds)])).digest('hex');
  if (!input) return {...view,version};
  if (input.version!==version) throw new ConflictException();
  const entries=prepareWork(course,view,terms,input);
  const lock=await m.classes.updateOne({_id:group._id,revision:group.revision},{$inc:{revision:1}},{session});
  if (lock.matchedCount!==1) throw new ConflictException();
  await m.assessments.insertMany(entries.map(entry=>({...entry,classId:group._id})),{session,ordered:true});
  return {created:entries.length};
}
