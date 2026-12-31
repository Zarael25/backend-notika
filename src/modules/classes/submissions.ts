import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import type { Work } from '../classroom/work';
import type { Submission } from '../classroom/submissions';
import type { ClassroomPath } from './class.dto';
import { readRoster } from './roster';

export type Participant={studentCode:string;displayName:string;parallel:string;listNumber:number;googleId?:string};
const states=['NEW','CREATED','TURNED_IN','RETURNED','RECLAIMED_BY_STUDENT'];

function evaluate(row:Submission,max:number) {
  const history=[...row.history].sort((a,b)=>Date.parse(a.stateTimestamp)-Date.parse(b.stateTimestamp));
  const transitions=history.filter(e=>states.includes(e.state));
  const deliveries=transitions.filter(e=>e.state==='TURNED_IN').length;
  const reclaimed=transitions.some(e=>e.state==='RECLAIMED_BY_STUDENT') || row.state==='RECLAIMED_BY_STUDENT';
  const returned=transitions.some(e=>e.state==='RETURNED') || row.state==='RETURNED';
  const resubmitted=deliveries>1 || (row.state==='TURNED_IN' && (returned || reclaimed));
  const posted=row.state==='TURNED_IN' || row.state==='RETURNED';
  const raw=row.assignedGrade;
  const changed=transitions.length>0 && transitions.at(-1)?.state!==row.state;
  const issue=!states.includes(row.state) || changed || history.some(e=>!Number.isFinite(Date.parse(e.stateTimestamp))) ?
    'Historial inconsistente' :
    raw!==undefined && (!Number.isFinite(raw) || (raw!==0 && raw<1) || raw>max) ? 'Nota fuera de escala' :
    raw!==undefined && raw!==0 && (!posted || (row.state==='TURNED_IN' && returned)) ? 'Verificar nota y última entrega' : '';
  const status=issue?'review':raw!==undefined?'graded':posted?'pendingGrade':'pendingDelivery';
  const basis=issue?undefined:raw===0?'zero' as const:status==='pendingDelivery'?'pendingDelivery' as const:undefined;
  return {status,state:row.state,late:row.late,attached:row.attached,reclaimed,returned,resubmitted,
    deliveries,issue,basis,score:basis?1:status==='graded'?raw:undefined,observed:(issue || raw===0) && Number.isFinite(raw)?raw:undefined};
}

export function compareSubmissions(work:Work,submissions:Submission[],people:Participant[],localMax?:number) {
  const max=work.maxPoints;
  const all=work.assigneeMode==='ALL_STUDENTS';
  const recipients=work.individualStudentsOptions?.studentIds;
  if(!all && (!Array.isArray(recipients) || recipients.some(id=>typeof id!=='string' || !id.trim()) ||
      recipients.length!==new Set(recipients).size)) throw new ConflictException();
  const assigned=new Set(recipients);
  if (!max || !Number.isFinite(max) || max<1 || (!all && (work.assigneeMode!=='INDIVIDUAL_STUDENTS' || !assigned.size)))
    throw new ConflictException();
  const codes=new Set<string>(),links=new Set<string>();
  const byUser=new Map<string,Submission[]>();
  const ids=new Set<string>();
  for (const row of submissions) {
    if (row.courseWorkId!==work.id || ids.has(row.id)) throw new ConflictException();
    ids.add(row.id);
    byUser.set(row.userId,[...(byUser.get(row.userId)??[]),row]);
  }
  const rows=people.map(({googleId,...person})=>{
    if (codes.has(person.studentCode) || (googleId && links.has(googleId))) throw new ConflictException();
    codes.add(person.studentCode);
    if (!googleId) return {...person,status:'review',issue:'Sin vínculo con Classroom'};
    links.add(googleId);
    const matches=byUser.get(googleId)??[];
    if (!all && !assigned.has(googleId)) return matches.length ?
      {...person,status:'review',issue:'Entrega fuera de los destinatarios'} : {...person,status:'unassigned',issue:''};
    if (matches.length!==1) return {...person,status:'review',issue:matches.length?'Entrega duplicada':'Sin registro de Google'};
    return {...person,...evaluate(matches[0],Math.min(max,localMax??max))};
  });
  const unmatchedRecipients=all?0:[...assigned].filter(id=>!links.has(id) && !byUser.has(id)).length;
  return {title:work.title,individual:!all,unmatchedRecipients,max:localMax??max,sourceMax:max,rows,unmatched:unmatchedRecipients+submissions.filter(s=>!links.has(s.userId)).length};
}

export async function classParticipants(m:DatabaseService['models'],session:ClientSession,path:ClassroomPath,actor:{id:string;assistant:boolean},seatIds?:Map<string,string>) {
  const scope={institutionId:path.id,academicYear:Number(path.year)};
  const group=await m.classes.findOne({...scope,_id:path.classId}).session(session);
  if (!group) throw new ConflictException();
  const courses=await m.courses.find({...scope,active:true,_id:{$in:group.courseIds}}).sort({grade:1,section:1,shift:1}).session(session);
  const people:Participant[]=[];
  for (const course of courses) {
    const roster=await readRoster(m,session,{...path,courseId:String(course._id)},actor,seatIds);
    const shift=course.shift==='morning'?'Mañana':course.shift==='afternoon'?'Tarde':'Noche';
    for (const {displayName,studentCode,listNumber,status,enrollmentId} of roster.students) {
      if (status==='enrolled' && (enrollmentId || (actor.assistant && seatIds?.has(studentCode)))) people.push({displayName,studentCode,listNumber,parallel:course.grade+'º '+course.section+' · '+shift});
    }
  }
  const users=await m.users.find({studentCode:{$in:people.map(p=>p.studentCode)},systemRole:{$exists:false}})
    .select('studentCode classroomUserId').session(session);
  const links=new Map(users.map(u=>[u.studentCode,u.classroomUserId]));
  return people.map(p=>({...p,googleId:links.get(p.studentCode)}));
}

type Previous={original?:{score:number;basis?:string};assignmentStatus:string;hasDiscrepancy?:boolean;draft?:{source:string;status?:string};published?:unknown};
export function difference(row:{status:string;issue:string;score?:number;basis?:string},prior?:Previous) {
  const previous=prior?.original?.score;
  const conflict=(reason:string)=>({action:'conflict',reason,previous});
  if (row.issue || row.status==='review') return conflict(row.issue || 'Revisar entrega');
  if (prior?.hasDiscrepancy) return conflict('Discrepancia pendiente en Notika');
  if (row.status==='unassigned') return prior && prior.assignmentStatus!=='unassigned' ?
    conflict('Ya no figura entre los destinatarios') : {action:'excluded'};
  if (!prior) return {action:'create'};
  if (prior.assignmentStatus!=='assigned') return conflict('Cambió la asignación individual');
  if (previous===row.score && prior.original?.basis===row.basis) return {action:'same',previous};
  if (prior.draft?.source==='manual' || prior.draft?.status==='syncing' || prior.published) return conflict('Revisar ajuste manual o nota publicada');
  if (row.status==='pendingGrade' && prior.original?.basis==='pendingDelivery') return {action:'change',previous};
  if (row.score===undefined) return conflict('Classroom ya no muestra la nota anterior');
  return {action:'change',previous};
}

export async function previewGrades(m:DatabaseService['models'],session:ClientSession,classId:string,course:string,
  workId:string,result:ReturnType<typeof compareSubmissions>,seatIds:Map<string,string>,submissions:Submission[]=[],people:Participant[]=[]) {
  const assessment=await m.assessments.findOne({classId,externalId:'classroom:'+course+':'+workId}).session(session);
  const grades=assessment ? await m.grades.find({assessmentId:assessment._id,classEnrollmentId:{$in:[...seatIds.values()]}})
    .select('classEnrollmentId assignmentStatus revision original.score original.basis draft.source draft.status published.version hasDiscrepancy').session(session) : [];
  const preview=compareOriginals(result,seatIds,submissions,people,grades,assessment?.excludedSeats);
  if(!assessment) return preview;
  const readings=await m.importRows.find({assessmentId:assessment._id,classEnrollmentId:{$in:[...seatIds.values()]}})
    .select('classEnrollmentId readAt title delivery score observed reason').sort({readAt:-1}).session(session).lean();
  const history=new Map<string,Array<{readAt:Date;title?:string;delivery?:string;score?:number;reason?:string}>>();
  for(const entry of readings){
    const seat=String(entry.classEnrollmentId);
    const list=history.get(seat)??[];
    if(list.length>=10) continue;
    list.push({readAt:entry.readAt,title:entry.title,delivery:entry.delivery,score:entry.observed??entry.score,reason:entry.reason});
    history.set(seat,list);
  }
  return {...preview,rows:preview.rows.map(r=>({...r,history:history.get(seatIds.get(r.studentCode)!)}))};
}

export function compareOriginals(result:ReturnType<typeof compareSubmissions>,seatIds:Map<string,string>,
  submissions:Submission[],people:Participant[],grades:Array<Previous & {classEnrollmentId:unknown;revision?:number}>,excludedSeats:unknown[]=[]) {
  const excluded=new Set(excludedSeats.map(String));
  const bySeat=new Map(grades.map(g=>[String(g.classEnrollmentId),g]));
  if (bySeat.size!==grades.length) throw new ConflictException();
  const rows=result.rows.map(row=>{
    const seat=seatIds.get(row.studentCode);
    if (!seat) throw new ConflictException();
    const prior=bySeat.get(seat);
    if(excluded.has(seat)) return {...row,localExcluded:true,action:'excluded',previous:prior?.original?.score,
      reason:'Exclusión local en Notika',score:undefined,basis:undefined};
    return {...row,localExcluded:false,...difference(row,prior)};
  });
  const snapshot=createHash('sha256').update(JSON.stringify([rows,people,[...seatIds],
    [...submissions].sort((a,b)=>a.id.localeCompare(b.id)),
    rows.map(r=>bySeat.get(seatIds.get(r.studentCode)!)?.revision)])).digest('hex');
  return {...result,rows,snapshot};
}
