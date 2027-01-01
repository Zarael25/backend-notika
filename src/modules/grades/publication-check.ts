import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';

type Published={syncAttemptId:unknown;score:number;revision:number;result:string;publishedAt:Date};

// Both the student API and notice selection must follow the published snapshot,
// even when a more recent draft or unsuccessful sync exists.
export async function publicationCheck(m:DatabaseService['models'],term:{classId:unknown;periodId:unknown},
  attemptIds:unknown[],studentCodes:string[],session?:ClientSession){
    const options=session?{session}:{};
    const attempts = await m.syncAttempts.find({
      _id: { $in: attemptIds },
      status: 'verified', studentCode: { $in: studentCodes },
    }, 'studentCode gradeId revision reviewItemId sentScore readScore writtenAt verifiedAt',options);
    const approvals = await m.reviewItems.find({
      _id: { $in: attempts.map(a => a.reviewItemId) }, decision: 'approved',
    }, 'gradeId revision gradeHistoryId decidedAt decidedBy ownerUserId reviewBatchId score studentCode',options);
    const global=approvals.filter(a=>a.ownerUserId);
    const owners=global.length?await m.users.find({_id:{$in:global.map(a=>a.ownerUserId)},systemRole:'owner'},'_id',options):[];
    const batches=global.length?await m.reviewBatches.find({...term,_id:{$in:global.map(a=>a.reviewBatchId)}},'ownerUserId',options):[];
    const proposals = await m.gradeHistory.find({
      _id: { $in: approvals.map(a => a.gradeHistoryId) }, action: 'proposed',
    }, 'gradeId revision score result',options);
    const syncById=new Map(attempts.map(r=>[String(r._id),r]));
    const approvalById=new Map(approvals.map(r=>[String(r._id),r]));
    const proposalById=new Map(proposals.map(r=>[String(r._id),r]));
    return (gradeId:unknown,p:Published,maxScore:number,studentCode:string)=>{
        const sync = syncById.get(String(p.syncAttemptId));
        const approval = approvalById.get(String(sync?.reviewItemId));
        const proposal = proposalById.get(String(approval?.gradeHistoryId));
        if (!sync || sync.studentCode!==studentCode || !approval || !proposal ||
            (approval.ownerUserId ? (approval.decidedBy || approval.score!==p.score || approval.studentCode!==studentCode ||
              !owners.some(u=>u._id.equals(approval.ownerUserId)) ||
              !batches.some(b=>b._id.equals(approval.reviewBatchId) && b.ownerUserId?.equals(approval.ownerUserId))) : !approval.decidedBy) ||
            ![sync, approval, proposal].every(row => row.gradeId.equals(gradeId) && row.revision === p.revision) ||
            !(approval.decidedAt <= sync.writtenAt && sync.writtenAt <= sync.verifiedAt && sync.verifiedAt <= p.publishedAt) ||
            !(p.score >= 1 && p.score <= maxScore) || (p.result === 'copied' && p.score !== 2) || (p.result === 'notSubmitted' && p.score !== 1) ||
            proposal.result !== p.result || proposal.score !== p.score ||
            sync.sentScore !== p.score || sync.readScore !== p.score) return false;
        return true;
    };
}
