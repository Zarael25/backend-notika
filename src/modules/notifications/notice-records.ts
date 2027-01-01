import { Types } from 'mongoose';
import { checkNotice } from './notice-rules';

type Actor=Parameters<typeof checkNotice>[0] & {userId:string};
type Plan=Parameters<typeof checkNotice>[2];
type VerifiedGrade={userId:string;classEnrollmentId:string;version:number};

// Both plans come from server-side review. Authentication and roster resolution
// belong to the caller. This builder performs no writes or external deliveries.
export function noticeRecords(actor:Actor,requestId:string,confirmed:boolean,reviewed:Plan,current:Plan,
  verifiedGrades:ReadonlyMap<string,VerifiedGrade>){
  if(checkNotice(actor,confirmed,reviewed,current)!=='ready' || !requestId.trim())
    throw new Error('Notice authorization required');
  const {classId,periodId,subject,kind,title,message,includePush,targets}=current;
  const batch={
    _id:new Types.ObjectId(),adminId:actor.userId,authorType:'owner',requestId:requestId.trim(),
    classId,periodId,subject,kind,title,message,authorizedAt:new Date(),
    channels:includePush?['inbox','push']:['inbox'],
  };
  const users=new Set<string>(),seats=new Set<string>(),grades=new Set<string>();
  const recipients=targets.map(({userId,enrollmentId,courseId,gradeVersions})=>{
    if(users.has(userId) || seats.has(enrollmentId))throw new Error('Duplicate recipient');
    users.add(userId);
    seats.add(enrollmentId);
    const versions=gradeVersions.map(({gradeId,version})=>{
      if(grades.has(gradeId))throw new Error('Duplicate grade');
      const source=verifiedGrades.get(gradeId);
      if(!source || source.userId!==userId || source.classEnrollmentId!==enrollmentId || source.version!==version)
        throw new Error('Publication does not match recipient');
      grades.add(gradeId);
      return {gradeId,version};
    });
    return {notificationBatchId:batch._id,userId,classEnrollmentId:enrollmentId,courseId,
      kind,status:'pending',...(kind==='grades'?{gradeVersions:versions}:{})};
  });
  return {batch,recipients};
}
