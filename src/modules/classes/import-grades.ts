import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import type { Submission } from '../classroom/submissions';
import type { ClassroomPath, ImportInput } from './class.dto';
import { classParticipants, compareSubmissions, compareOriginals } from './submissions';
import { classWork } from './work';

type Models=DatabaseService['models'];
type Source=Parameters<typeof classWork>[4];
type Actor={id:string;assistant:boolean};
const fingerprint=(input:ImportInput)=>createHash('sha256').update(JSON.stringify([
  input.ordinal,input.version,input.items.map(i=>[i.id,i.snapshot,i.category,i.number,i.reviewedRecipients])
])).digest('hex');

export async function previousBatch(m:Models,classId:string,input:ImportInput,session?:ClientSession) {
  const batch=await m.importBatches.findOne({classId,requestId:input.requestId}).session(session??null);
  if(!batch) return;
  if(batch.fingerprint!==fingerprint(input) || batch.status!=='completed') throw new ConflictException();
  return {...batch.summary.toObject(),replayed:true};
}

export function updateOriginal(grade:Record<string,any>,score:number,importRowId:Types.ObjectId,createdAt:Date,basis?:'zero'|'pendingDelivery') {
  if(grade.original?.score===score && grade.original.basis===basis) return;
  grade.original={score,importRowId,...(basis?{basis}:{})};
  if(grade.hasDiscrepancy || grade.draft?.source==='manual' || grade.draft?.status==='syncing' || grade.published) {
    grade.hasDiscrepancy=true;
    return;
  }
  const revision=(grade.revision??0)+1;
  const gradeHistoryId=new Types.ObjectId();
  grade.revision=revision;
  grade.approvedReviewItemId=undefined;
  grade.draft={source:'classroom',score,revision,status:'pending',gradeHistoryId};
  return {_id:gradeHistoryId,gradeId:grade._id,revision,sequence:1,previousScore:null,score,
    action:'proposed',result:basis?'notSubmitted':'graded',
    reason:basis==='zero'?'Cero de Classroom registrado como 1':basis?'Pendiente de entrega':'Original de Classroom',service:'classroom',createdAt,importRowId};
}

export async function saveImport(m:Models,session:ClientSession,path:ClassroomPath,actor:Actor,course:string,
  source:Source,deliveries:Map<string,Submission[]>,input:ImportInput) {
  const {classId}=path;
  const prior=await previousBatch(m,classId,input,session);
  if(prior) return prior;
  const view=await classWork(m,session,path,course,source);
  if(!('rows' in view) || view.version!==input.version || !input.items.length ||
    new Set(input.items.map(i=>i.id)).size!==input.items.length) throw new ConflictException();
  const fresh=input.items.filter(item=>{
    const work=view.rows.find(w=>w.id===item.id);
    if(!work || work.issue || work.ordinal!==input.ordinal || (work.recipients!==null && item.reviewedRecipients!==true)) throw new ConflictException();
    if(work.code && work.code.toUpperCase().replace(/^([A-Z]+)0+/,'$1')!==
      (item.category==='practice'?'TP':'EX')+item.number) throw new ConflictException();
    return !work.code;
  });
  // All writers take the same class lock, including imports with no new columns.
  if(fresh.length) await classWork(m,session,path,course,source,{...input,items:fresh});
  else await m.classes.updateOne({_id:classId},{$inc:{revision:1}},{session});
  const seats=new Map<string,string>();
  const people=await classParticipants(m,session,path,actor,seats);
  if(!people.length) throw new ConflictException();
  const linked=new Set(people.map(p=>p.googleId));
  const batchId=new Types.ObjectId(),startedAt=new Date();
  const summary={ordinal:input.ordinal,activities:input.items.length,created:0,changed:0,unchanged:0,
    conflicts:0,excluded:0,pending:0,renamed:0};
  const operations={create:'created',change:'changed',same:'unchanged',conflict:'conflicts',excluded:'excluded'} as const;
  const batch=new m.importBatches({_id:batchId,classId,startedAt,source:'classroom',status:'completed',
    requestId:input.requestId,ownerId:actor.id,fingerprint:fingerprint(input)});
  const assessments=await m.assessments.find({classId,externalId:{$in:input.items.map(i=>'classroom:'+course+':'+i.id)}}).session(session);
  const existing=await m.grades.find({assessmentId:{$in:assessments.map(a=>a._id)},classEnrollmentId:{$in:[...seats.values()]}}).session(session);
  const entries=[],history=[],writes=[];
  for(const item of input.items) {
    const work=source.works.find(w=>w.id===item.id),submissions=deliveries.get(item.id);
    if(!work || !submissions) throw new ConflictException();
    const assessment=assessments.find(a=>a.externalId==='classroom:'+course+':'+item.id);
    if(!assessment) throw new ConflictException();
    const previous=existing.filter(g=>String(g.assessmentId)===assessment.id);
    const result=compareOriginals(compareSubmissions(work,submissions,people,assessment.maxScore),seats,submissions,people,previous,assessment.excludedSeats);
    if(result.snapshot!==item.snapshot) throw new ConflictException();
    if(assessment.title!==work.title) {
      assessment.title=work.title;
      await assessment.save({session});
      summary.renamed++;
    }
    batch.periodId=assessment.periodId;
    const assessmentId=assessment._id;
    const grades=new Map(previous.map(g=>[String(g.classEnrollmentId),g]));
    const common={importBatchId:batchId,assessmentId,title:work.title,maxScore:result.max,readAt:startedAt};
    for(let i=0;i<result.unmatchedRecipients;i++){
      entries.push({...common,status:'unmatched',reason:'Destinatario sin inscripción vinculada'});
      summary.conflicts++;
    }
    for(const sub of submissions) if(!linked.has(sub.userId)){
      entries.push({...common,externalSubmissionId:sub.id,status:'unmatched',observed:sub.assignedGrade});
      summary.conflicts++;
    }
    for(const [index,row] of result.rows.entries()) {
      const classEnrollmentId=seats.get(row.studentCode)!;
      const matches=submissions.filter(s=>s.userId===people[index].googleId);
      const action=row.action as keyof typeof operations;
      summary[operations[action]]++;
      const score='score' in row?row.score:undefined;
      if(row.localExcluded){
        entries.push({...common,classEnrollmentId,delivery:'localExcluded',comparison:'excluded',status:'ignored',
          reason:'Exclusión local en Notika'});
        continue;
      }
      const issue=row.status==='review';
      const excluded=row.status==='unassigned';
      const entry={...common,classEnrollmentId,delivery:row.status,comparison:action,
        reason:'reason' in row?row.reason:undefined,score,
        status:issue?'invalid':excluded?'ignored':'matched'};
      const importRowId=new Types.ObjectId();
      if(matches.length) matches.forEach((sub,i)=>entries.push({...entry,_id:i?new Types.ObjectId():importRowId,
        externalSubmissionId:sub.id,observed:issue || sub.assignedGrade===0?sub.assignedGrade:undefined}));
      else entries.push({...entry,_id:importRowId});
      const priorGrade=grades.get(classEnrollmentId);
      if(issue || excluded || priorGrade?.assignmentStatus==='unassigned') {
        if(priorGrade && action==='conflict' && !priorGrade.hasDiscrepancy){
          priorGrade.hasDiscrepancy=true;
          writes.push(priorGrade);
        }
        continue;
      }
      const grade=priorGrade??new m.grades({assessmentId,classEnrollmentId,assignmentStatus:'assigned',hasDiscrepancy:false});
      if(row.status==='pendingGrade' || row.status==='pendingDelivery') summary.pending++;
      if(score===undefined) {
        if(grade.original?.basis==='pendingDelivery' && action==='change' && grade.draft?.source!=='manual'){
          grade.original=undefined;
          grade.draft=undefined;
          grade.approvedReviewItemId=undefined;
        } else if(grade.original) grade.hasDiscrepancy=true;
      } else {
        const proposal=updateOriginal(grade,score,importRowId,startedAt,'basis' in row?row.basis:undefined);
        if(proposal) history.push(proposal);
      }
      if(grade.isNew || grade.isModified()) writes.push(grade);
    }
  }
  await m.importRows.insertMany(entries,{session,ordered:true});
  if(history.length) await m.gradeHistory.insertMany(history,{session,ordered:true});
  if(writes.length) await m.grades.bulkSave(writes,{session,ordered:true});
  batch.summary=summary;
  await batch.save({session});
  return {...summary,replayed:false};
}
