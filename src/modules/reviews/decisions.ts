import {ConflictException} from '@nestjs/common';
import {Types,type ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {ReviewRequest} from '../classes/class.dto';
import type {syncPreview} from '../sheets/preview';

type Scope=Parameters<typeof syncPreview>[0];
type Book=Parameters<typeof syncPreview>[2];
type View=ReturnType<typeof syncPreview>;
const stale=():never=>{throw new ConflictException({code:'staleDecision'});};

export function selectedDecisions(scope:Scope,book:Book,view:View,input:ReviewRequest){
  const keys=new Set(input.keys);
  if(!input.confirmed || !keys.size || keys.size!==input.keys.length || !input.reason.trim() ||
    !['approved','rejected'].includes(input.decision))return stale();
  const selected=view.students.flatMap((student,i)=>student.cells.flatMap((cell,j)=>{
    if(!cell.key || !keys.has(cell.key))return [];
    const grade=book.students[i].cells[j];
    const link=scope.links.find(l=>l.tabTitle===student.tab);
    if(!link || cell.decision!=='pending' || cell.proposal==null || !grade.gradeId || !grade.historyId ||
      !grade.revision || grade.draftRevision!==grade.revision || grade.draft!==cell.proposal ||
      !['create','change','same'].includes(cell.status) || !cell.address)return stale();
    return [{gradeId:grade.gradeId,historyId:grade.historyId,revision:grade.revision,score:cell.proposal,
      fingerprint:cell.key,studentCode:student.studentCode,tabId:link.tabId,cell:cell.address,
      assessmentId:book.activities[j].id,seatId:book.students[i].seatId,status:grade.draftStatus}];
  }));
  if(selected.length!==keys.size || new Set(selected.map(r=>r.gradeId)).size!==keys.size)return stale();
  return selected;
}

export async function saveDecisions(m:DatabaseService['models'],session:ClientSession,scope:Scope,book:Book,
  view:View,input:ReviewRequest,ownerUserId:string){
  const selected=selectedDecisions(scope,book,view,input);
  const period=await m.periods.findOne({institutionId:scope.institutionId,academicYear:scope.academicYear,
    ordinal:scope.ordinal,sheetFileId:scope.fileId,sheetRevision:scope.revision}).session(session);
  if(!period)return stale();
  const history=await m.gradeHistory.find({gradeId:{$in:selected.map(r=>r.gradeId)}})
    .select('gradeId action score result revision sequence').session(session);
  const proposals=new Map(history.map(h=>[String(h._id),h]));
  const sequences=new Map<string,number>();
  for(const h of history){
    const key=h.gradeId+':'+h.revision;
    sequences.set(key,Math.max(h.sequence,sequences.get(key)??0));
  }
  const reviewBatchId=new Types.ObjectId(),now=new Date();
  const items=[],events=[],writes=[];
  for(const r of selected){
    const proposal=proposals.get(r.historyId);
    if(!proposal || proposal.action!=='proposed' || String(proposal.gradeId)!==r.gradeId ||
      proposal.revision!==r.revision || proposal.score!==r.score)return stale();
    const itemId=new Types.ObjectId();
    items.push({_id:itemId,reviewBatchId,gradeHistoryId:r.historyId,gradeId:r.gradeId,revision:r.revision,
      decision:input.decision,ownerUserId,decidedAt:now,fileId:scope.fileId,tabId:r.tabId,cell:r.cell,
      score:r.score,studentCode:r.studentCode,fingerprint:r.fingerprint});
    events.push({gradeId:r.gradeId,revision:r.revision,sequence:(sequences.get(r.gradeId+':'+r.revision)??1)+1,
      score:r.score,result:proposal.result,action:input.decision,actorUserId:ownerUserId,actorRole:'owner',
      reason:input.reason.trim(),createdAt:now});
    const update=input.decision==='approved'?
      {$set:{'draft.status':'approved',approvedReviewItemId:itemId,approvalStamp:r.fingerprint},$unset:{rejectedRevision:1}}:
      {$set:{rejectedRevision:r.revision},$unset:{draft:1,approvedReviewItemId:1,approvalStamp:1}};
    writes.push({updateOne:{filter:{_id:r.gradeId,assessmentId:r.assessmentId,classEnrollmentId:r.seatId,
      assignmentStatus:'assigned',hasDiscrepancy:{$ne:true},revision:r.revision,'draft.revision':r.revision,
      'draft.status':r.status,'draft.score':r.score,'draft.gradeHistoryId':r.historyId},update}});
  }
  const lock=await m.classes.updateOne({_id:scope.classId,revision:scope.classRevision},{$inc:{revision:1}},{session});
  if(lock.matchedCount!==1)return stale();
  await m.reviewBatches.insertMany([{_id:reviewBatchId,classId:scope.classId,periodId:period._id,mode:'manual',
    ownerUserId,createdAt:now}],{session,ordered:true});
  await m.reviewItems.insertMany(items,{session,ordered:true});
  await m.gradeHistory.insertMany(events,{session,ordered:true});
  const saved=await m.grades.bulkWrite(writes,{session});
  if(saved.matchedCount!==selected.length)return stale();
  return {decision:input.decision,saved:selected.length};
}
