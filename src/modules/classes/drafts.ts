import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import type { DraftInput, GradebookPath } from './class.dto';
import { readGradebook } from './gradebook';

type Current={status:string;original?:number;basis?:string;draftStatus?:string;draftResult?:string;localExcluded?:boolean};
export function proposal(value:string,cell:Current,max:number,assistant:boolean){
  if(cell.localExcluded || !['graded','pendingGrade','pendingDelivery'].includes(cell.status) ||
    (cell.draftStatus && !['pending','failed'].includes(cell.draftStatus))) throw new ConflictException();
  if(assistant && (value==='copy' || cell.draftResult==='copied')) throw new ForbiddenException();
  if(value==='pending') return {result:'pendingGrade',score:undefined};
  if(value==='restore' && cell.original==null) throw new BadRequestException();
  if(value==='copy' && cell.status==='pendingDelivery') throw new BadRequestException();
  const points=value==='restore'?cell.original!:value==='missing'?1:value==='copy'?2:Number(value.replace(',','.'));
  const score=points===0?1:points;
  if(!Number.isFinite(score) || score<1 || score>max) throw new BadRequestException();
  const result=value==='copy'?'copied':value==='missing' || points===0 ||
    (value==='restore' && cell.basis==='pendingDelivery')?'notSubmitted':'graded';
  return {result,score};
}

export async function saveDrafts(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,
  input:DraftInput,actor:{id:string;assistant:boolean}){
  const book=await readGradebook(m,session,path,actor);
  if(!book.canEdit) throw new ForbiddenException();
  if(!input.confirmed || !input.reason.trim() || book.revision!==input.revision) throw new ConflictException();
  if(input.changes.some(c=>c.value==='copy') && input.copyConfirmed!==true) throw new BadRequestException();
  const seen=new Set<string>();
  const plans=input.changes.map(({seatId,assessmentId,value})=>{
    const row=book.students.find(r=>r.seatId===seatId);
    const index=book.activities.findIndex(a=>a.id===assessmentId);
    const key=seatId+':'+assessmentId;
    if(!row || index<0 || seen.has(key)) throw new ConflictException();
    seen.add(key);
    return {seatId,assessmentId,value,...proposal(value,row.cells[index],book.activities[index].max,actor.assistant)};
  });
  const grades=await m.grades.find({$or:plans.map(p=>({assessmentId:p.assessmentId,classEnrollmentId:p.seatId}))}).session(session);
  if(grades.length!==plans.length) throw new ConflictException();
  const history=[],writes=[];
  for(const plan of plans){
    const grade=grades.find(g=>String(g.assessmentId)===plan.assessmentId && String(g.classEnrollmentId)===plan.seatId);
    if(!grade || grade.assignmentStatus!=='assigned' || grade.hasDiscrepancy) throw new ConflictException();
    const revision=(grade.revision??0)+1;
    const gradeHistoryId=new Types.ObjectId();
    const previousScore=grade.draft?grade.draft.score??null:grade.published?.score??grade.original?.score??null;
    const reason=plan.value==='restore'?'Restaurar original · '+input.reason:input.reason;
    history.push({_id:gradeHistoryId,gradeId:grade._id,revision,sequence:1,previousScore,score:plan.score,
      result:plan.result,action:'proposed',reason,actorUserId:actor.id,actorRole:actor.assistant?'assistant':'owner',createdAt:new Date()});
    grade.revision=revision;
    grade.draft={revision,gradeHistoryId,source:'manual',status:'pending',score:plan.score,result:plan.result};
    grade.approvedReviewItemId=undefined;
    await grade.validate();
    writes.push({updateOne:{filter:{_id:grade._id},update:{$set:{revision,draft:grade.draft.toObject()},$unset:{approvedReviewItemId:1}}}});
  }
  const lock=await m.classes.updateOne({_id:path.classId,revision:input.revision},{$inc:{revision:1}},{session});
  if(lock.matchedCount!==1) throw new ConflictException();
  await m.gradeHistory.insertMany(history,{session,ordered:true});
  const saved=await m.grades.bulkWrite(writes,{session});
  if(saved.matchedCount!==plans.length) throw new ConflictException();
  return {saved:plans.length};
}
