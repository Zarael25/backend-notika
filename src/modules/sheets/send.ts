import {ConflictException} from '@nestjs/common';
import {Types,type ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {syncPreview} from './preview';

type Scope=Parameters<typeof syncPreview>[0];
type Book=Parameters<typeof syncPreview>[2];
type View=ReturnType<typeof syncPreview>;
type Models=DatabaseService['models'];
const stop=():never=>{throw new ConflictException({code:'staleSync'});};
type Target={tabId:number;cell:string;score:number;max:number;unchanged:boolean};

export function gradeRequests(rows:Target[]){
  if(!rows.length || rows.length>1000)return stop();
  const seen=new Set<string>();
  return rows.flatMap(r=>{
    const key=r.tabId+':'+r.cell;
    if(seen.has(key) || !Number.isSafeInteger(r.tabId) || r.tabId<0 || !/^[G-KM-S][1-9][0-9]{0,6}$/.test(r.cell) ||
      Number(r.cell.slice(1))<6 || !Number.isFinite(r.score) || !Number.isFinite(r.max) || r.score<1 || r.score>r.max)return stop();
    seen.add(key);
    if(r.unchanged)return [];
    return [{updateCells:{start:{sheetId:r.tabId,rowIndex:Number(r.cell.slice(1))-1,columnIndex:r.cell.charCodeAt(0)-65},
      rows:[{values:[{userEnteredValue:{numberValue:r.score}}]}],fields:'userEnteredValue'}}];
  });
}

// Never retry a request with an uncertain outcome. Verification is a separate step.
export async function sendGrades(token:string,fileId:string,rows:Target[]){
  const requests=gradeRequests(rows);
  if(!requests.length)return 0;
  if(!/^[a-zA-Z0-9_-]{20,128}$/.test(fileId))return stop();
  const res=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+fileId+':batchUpdate',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},redirect:'error',
    signal:AbortSignal.timeout(20000),body:JSON.stringify({requests})});
  if(!res.ok)throw new Error('Sheet write not confirmed');
  const data=await res.json();
  if(data.spreadsheetId!==fileId || data.replies?.length!==requests.length)throw new Error('Incomplete response');
  return requests.length;
}

export function approvedRows(scope:Scope,book:Book,view:View,keys:string[]){
  const wanted=new Set(keys);
  if(!wanted.size || wanted.size!==keys.length || view.fileId!==scope.fileId || view.classId!==scope.classId ||
    view.ordinal!==scope.ordinal)return stop();
  const rows=view.students.flatMap((s,i)=>s.cells.flatMap((c,j)=>{
    if(!c.syncKey || !wanted.has(c.syncKey))return [];
    const g=book.students[i].cells[j],a=book.activities[j];
    const link=scope.links.find(l=>l.tabTitle===s.tab);
    const h=view.headers.find(x=>x.tab===s.tab && x.code===view.activities[j].code);
    if(!link || !h || h.status!=='same' || h.column!==c.address[0] || !a.linked ||
      !g.gradeId || !g.historyId || !g.approvalId || !g.revision || g.revision!==g.draftRevision ||
      g.draftStatus!=='approved' || g.approvalStamp!==c.syncKey || c.decision!=='approved' ||
      g.localExcluded || !['graded','pendingDelivery'].includes(g.status) || !['create','change','same'].includes(c.status) ||
      c.proposal==null || g.draft!==c.proposal || !book.students[i].seatId || book.students[i].studentCode!==s.studentCode)return stop();
    return [{gradeId:g.gradeId,historyId:g.historyId,approvalId:g.approvalId,revision:g.revision,
      fingerprint:c.syncKey,studentCode:s.studentCode,cell:c.address,score:c.proposal,max:a.max,unchanged:c.status==='same',
      assessmentId:a.id,seatId:book.students[i].seatId,tabId:link.tabId,courseId:link.courseId,expectedHeader:h.title}];
  }));
  if(rows.length!==wanted.size || new Set(rows.map(r=>r.gradeId)).size!==wanted.size)return stop();
  gradeRequests(rows);
  return rows;
}

type Rows=ReturnType<typeof approvedRows>;
export async function checkApprovals(m:Models,session:ClientSession,scope:Scope,rows:Rows,owner:string,reauthenticatedAt:Date,verified?:Map<string,{at:Date;result?:string}>){
  const period=await m.periods.findOne({institutionId:scope.institutionId,academicYear:scope.academicYear,
    ordinal:scope.ordinal,sheetFileId:scope.fileId,sheetRevision:scope.revision}).session(session);
  if(!period || !rows.length)return stop();
  const ids=rows.map(r=>r.approvalId);
  const approvals=await m.reviewItems.find({_id:{$in:ids},decision:'approved',ownerUserId:owner}).session(session);
  const batches=await m.reviewBatches.find({_id:{$in:approvals.map(a=>a.reviewBatchId)},ownerUserId:owner,
    classId:scope.classId,periodId:period._id}).session(session);
  const history=await m.gradeHistory.find({_id:{$in:rows.map(r=>r.historyId)},action:'proposed'}).session(session);
  for(const r of rows){
    const item=approvals.find(a=>String(a._id)===r.approvalId);
    if(!item || item.fingerprint!==r.fingerprint || item.fileId!==scope.fileId || item.tabId!==r.tabId ||
      item.cell!==r.cell || item.studentCode!==r.studentCode || item.score!==r.score || item.revision!==r.revision ||
      String(item.gradeId)!==r.gradeId || String(item.gradeHistoryId)!==r.historyId || !item.decidedAt ||
      item.decidedAt>(verified?.get(r.gradeId)?.at??reauthenticatedAt) || !batches.some(b=>String(b._id)===String(item.reviewBatchId)) ||
      !history.some(h=>String(h._id)===r.historyId && String(h.gradeId)===r.gradeId && h.revision===r.revision && h.score===r.score) ||
      item.decision!=='approved' || String(item.ownerUserId)!==owner){
      if(verified)continue;
      return stop();
    }
    const evidence=verified?.get(r.gradeId);
    if(evidence)evidence.result=history.find(h=>String(h._id)===r.historyId)?.result;
  }
  return period;
}

export async function reserveGrades(m:Models,session:ClientSession,scope:Scope,rows:Rows,owner:string,reauthenticatedAt:Date){
  const period=await checkApprovals(m,session,scope,rows,owner,reauthenticatedAt);
  const prior=await m.syncAttempts.find({reviewItemId:{$in:rows.map(r=>r.approvalId)}}).session(session);
  if(prior.some(p=>p.status!=='failed'))return stop();
  const lock=await m.classes.updateOne({_id:scope.classId,revision:scope.classRevision},{$inc:{revision:1}},{session});
  if(lock.matchedCount!==1)return stop();
  const mappings=[];
  const mapIds=new Map<string,Types.ObjectId>();
  for(const courseId of new Set(rows.map(r=>r.courseId))){
    const group=rows.filter(r=>r.courseId===courseId);
    const columns=[...new Map(group.map(r=>[r.assessmentId,{assessmentId:r.assessmentId,column:r.cell[0],expectedHeader:r.expectedHeader}])).values()];
    const mappingId=new Types.ObjectId();
    mapIds.set(courseId,mappingId);
    mappings.push({_id:mappingId,classId:scope.classId,periodId:period._id,courseId,version:scope.classRevision+1,
      spreadsheetRef:scope.fileId,sheetRef:String(group[0].tabId),studentCodeColumn:'B',columns,active:false});
  }
  const attempts=rows.map(r=>({
    _id:new Types.ObjectId(),reviewItemId:r.approvalId,gradeId:r.gradeId,revision:r.revision,
    sheetMappingId:mapIds.get(r.courseId)!,mappingVersion:scope.classRevision+1,
    operationId:'review:'+r.approvalId,attemptNumber:1+Math.max(0,...prior.filter(p=>String(p.reviewItemId)===r.approvalId).map(p=>p.attemptNumber)),
    studentCode:r.studentCode,cell:r.cell,sentScore:r.score,unchanged:r.unchanged,actorUserId:owner,
    reauthenticatedAt,startedAt:new Date(),status:'started'
  }));
  await m.sheetMappings.insertMany(mappings,{session,ordered:true});
  await m.syncAttempts.insertMany(attempts,{session,ordered:true});
  const saved=await m.grades.bulkWrite(rows.map((r,i)=>({updateOne:{filter:{_id:r.gradeId,revision:r.revision,
    assessmentId:r.assessmentId,classEnrollmentId:r.seatId,assignmentStatus:'assigned',hasDiscrepancy:{$ne:true},
    approvedReviewItemId:r.approvalId,approvalStamp:r.fingerprint,'draft.status':'approved','draft.revision':r.revision,
    'draft.score':r.score,'draft.gradeHistoryId':r.historyId},update:{$set:{'draft.status':'syncing',latestSyncAttemptId:attempts[i]._id}}}})),{session});
  if(saved.matchedCount!==rows.length)return stop();
  return attempts;
}

export async function finishGrades(m:Models,session:ClientSession,attempts:Awaited<ReturnType<typeof reserveGrades>>,
  status:'written'|'unknown'|'failed'){
  const ids=attempts.map(a=>a._id);
  const saved=await m.syncAttempts.updateMany({_id:{$in:ids},status:'started'},
    {$set:{status,...(status==='written'?{writtenAt:new Date()}:{})}},{session,runValidators:true});
  if(saved.matchedCount!==ids.length)return stop();
  if(status==='failed')await m.grades.updateMany({latestSyncAttemptId:{$in:ids},'draft.status':'syncing'},
    {$set:{'draft.status':'approved'}},{session});
}
