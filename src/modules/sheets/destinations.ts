import {ConflictException,NotFoundException} from '@nestjs/common';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import {requireCourseYear} from '../courses/course.rules';
import type {GradebookPath,SheetRequest} from '../classes/class.dto';
import type {Workbook} from './workbook';

type Course={id:string;grade:number;section:string;shift:string;level:string};
type Destination={classId:string;courseId:string;subjectId:string;tabId:number;tabTitle:string};
const clean=(s:unknown)=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').trim().replace(/\s+/g,' ').toUpperCase();
const grades=['','PRIMERO','SEGUNDO','TERCERO','CUARTO','QUINTO','SEXTO'];
const conflict=(code:string):never=>{throw new ConflictException({code});};

export function inspectDestination(tab:Workbook['tabs'][number],course:Course,subject:string,ordinal:number){
  const [period=[],label=[],fields=[],averages=[]]=tab.headers;
  const expected=course.grade+course.section.toUpperCase()+'-';
  const title=clean(tab.title);
  if(!title.startsWith(expected))return 'course';
  const suffix=title.slice(expected.length);
  const specialties:Record<string,string>={'DISENO GRAFICO':'D','SISTEMAS INFORMATICOS':'S','ELECTRONICA':'E'};
  if(!suffix || (specialties[clean(subject)]??clean(subject))!==suffix)return 'subject';
  if(!new RegExp('^'+ordinal+'(?:ER|RO|DO|O|°|º)? TRIMESTRE$').test(clean(period.find(Boolean))))return 'term';
  const heading=clean(label.find(Boolean)).replace(/^CURSO\s*:\s*/,'');
  if(heading!==grades[course.grade]+' '+course.section.toUpperCase())return 'header';
  if(clean(fields[1])!=='SIGLA' || clean(fields[2])!=='NOMBRE' || clean(fields[6])!=='SABER' ||
    clean(fields[12])!=='HACER' || !clean(averages[11]).includes('PROMEDIO SABER') ||
    !clean(averages[19]).includes('PROMEDIO HACER'))return 'template';
  return '';
}

export function checkedChoices(courses:Course[],choices:SheetRequest['choices'],options:{courseId:string;tabs:{tabId:number;title:string;issue:string}[]}[]){
  if(!courses.length || choices.length!==courses.length || new Set(choices.map(c=>c.tabId)).size!==choices.length ||
     new Set(choices.map(c=>c.courseId)).size!==choices.length)conflict('ambiguous');
  return courses.map(c=>{
    const choice=choices.find(x=>x.courseId===c.id);
    const tab=options.find(o=>o.courseId===c.id)?.tabs.find(t=>t.tabId===choice?.tabId);
    if(!tab || tab.issue)return conflict('invalidTab');
    return {courseId:c.id,tabId:tab.tabId,tabTitle:tab.title};
  });
}

export async function destinations(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,
  input?:SheetRequest,file?:Workbook){
  const scope={institutionId:path.id,academicYear:Number(path.year)},ordinal=Number(path.ordinal);
  await requireCourseYear(m,session,path.id,scope.academicYear);
  const period=await m.periods.findOne({...scope,ordinal}).session(session);
  const group=await m.classes.findOne({...scope,_id:path.classId,'gradingTerms.periodId':period?._id}).session(session);
  if(!period || !group)throw new NotFoundException();
  const subject=await m.subjects.findOne({_id:group.subjectId,institutionId:path.id,active:true}).session(session);
  if(!subject)throw new NotFoundException();
  const courses:Course[]=(await m.courses.find({...scope,_id:{$in:group.courseIds},active:true}).sort({grade:1,section:1,shift:1}).session(session))
    .map(c=>({id:c.id,grade:c.grade,section:c.section,shift:c.shift,level:c.level}));
  if(!courses.length || courses.length!==group.courseIds.length)conflict('inactive');
  const revision=period.sheetRevision??0;
  const saved:Destination[]=(period.sheetDestinations??[]).map((d:Destination)=>({courseId:String(d.courseId),subjectId:String(d.subjectId),
    classId:String(d.classId),tabId:d.tabId,tabTitle:d.tabTitle}));
  const other=saved.filter(d=>d.classId!==group.id);
  const own=saved.filter(d=>d.classId===group.id && d.subjectId===subject.id && courses.some(c=>c.id===d.courseId));
  const base={...scope,ordinal,classId:group.id,classRevision:group.revision,subject:subject.name,revision,courses,
    fileId:period.sheetFileId,name:period.sheetFileName,links:own};
  if(!input || !file)return base;
  if(input.revision!==revision || input.classRevision!==group.revision)conflict('stale');
  if(period.sheetFileId && file.id!==period.sheetFileId && other.length)conflict('sharedFile');
  if(await m.periods.exists({_id:{$ne:period._id},sheetFileId:file.id}).session(session))conflict('usedFile');
  const options=courses.map(c=>({courseId:c.id,tabs:file.tabs.filter(t=>clean(t.title).startsWith(c.grade+c.section.toUpperCase()+'-'))
    .map(t=>({tabId:t.tabId,title:t.title,issue:other.some(d=>d.tabId===t.tabId)?'occupied':inspectDestination(t,c,subject.name,ordinal)}))}));
  if(!input.confirmed)return {...base,preview:{fileId:file.id,name:file.name,options}};
  const links=checkedChoices(courses,input.choices,options).map(d=>({...d,classId:group.id,subjectId:subject.id}));
  const locked=await m.classes.updateOne({_id:group._id,revision:input.classRevision},{$inc:{revision:1}},{session});
  if(locked.matchedCount!==1)conflict('stale');
  const updated=await m.periods.updateOne({_id:period._id,sheetRevision:revision || {$exists:false}},
    {$set:{sheetFileId:file.id,sheetFileName:file.name,sheetDestinations:[...other,...links]},$inc:{sheetRevision:1}},
    {session,runValidators:true});
  if(updated.matchedCount!==1)conflict('stale');
  return {...base,links,fileId:file.id,name:file.name,revision:revision+1,classRevision:group.revision+1};
}
