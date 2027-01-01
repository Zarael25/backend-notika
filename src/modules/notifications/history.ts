import {ConflictException,NotFoundException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath,NoticeHistoryQuery,NoticeRetry} from '../classes/class.dto';
import {resolveRecipients} from './recipients';

type Models=DatabaseService['models'];
type Version={gradeId:unknown;version:number};
const stale=()=>new ConflictException({code:'staleNotice'});

export async function noticeHistory(m:Models,s:ClientSession,path:GradebookPath,owner:string,
  query:NoticeHistoryQuery,retry?:NoticeRetry){
  const {kind,courseId}=query;
  const {view,people,classRevision}=await resolveRecipients(m,s,path,{kind,courseId},owner);
  const {classId,periodId,ordinal,currentOrdinal}=view;
  const batches=await m.notificationBatches.find({classId,periodId,kind,authorType:'owner',adminId:owner,
    channels:'inbox',...(retry?{_id:retry.batchId}:{})})
    .select('title message channels authorizedAt').sort({authorizedAt:-1,_id:-1}).session(s);
  const rows=await m.notifications.find({notificationBatchId:{$in:batches.map(b=>b._id)},courseId,kind})
    .select('notificationBatchId userId classEnrollmentId gradeVersions status deliveredAt readAt pushStatus pushAttemptedAt retryRevision retriedAt')
    .sort({_id:1}).session(s);
  const users=await m.users.find({_id:{$in:rows.map(n=>n.userId)},studentCode:{$exists:true}})
    .select('profile.displayName studentCode').session(s);
  const profiles=new Map(users.map(u=>[String(u._id),u]));
  const active=new Map(people.map(p=>[p.userId,p]));
  const deliveries=new Map<string,typeof rows>();
  for(const row of rows){
    const key=String(row.notificationBatchId);
    if(!deliveries.has(key))deliveries.set(key,[]);
    deliveries.get(key)!.push(row);
  }
  const history=batches.flatMap(batch=>{
    const batchId=String(batch._id);
    const group=deliveries.get(batchId);
    if(!group)return [];
    const recipients=group.map(row=>{
      const user=profiles.get(String(row.userId));
      const person=active.get(String(row.userId));
      const eligible=ordinal<=currentOrdinal && person && person.enrollmentId===String(row.classEnrollmentId) &&
        (kind==='announcement' || (row.gradeVersions?.length>0 && row.gradeVersions.every((v:Version)=>
          person.publications.some(p=>p.gradeId===String(v.gradeId) && p.version===v.version))));
      const inboxPending=['pending','failed'].includes(row.status) && !row.deliveredAt && !row.readAt;
      const push=batch.channels.includes('push')?row.pushStatus??'unknown':'off';
      const retryInbox=!!eligible && inboxPending;
      const retryPush=!!eligible && (retryInbox || (row.status==='delivered' && !row.readAt)) &&
        (push==='pending' || push==='failed');
      return {id:String(row._id),displayName:user?.profile?.displayName??'Cuenta no disponible',
        studentCode:user?.studentCode??'',inbox:row.status,deliveredAt:row.deliveredAt,readAt:row.readAt,
        push,pushAttemptedAt:row.pushAttemptedAt,retriedAt:row.retriedAt,retryInbox,retryPush};
    });
    const retryable=recipients.filter(r=>r.retryInbox || r.retryPush);
    const stamp=retryable.length?createHash('sha256').update(JSON.stringify([owner,classId,periodId,courseId,kind,
      batchId,batch.title,batch.message,recipients,group.map(n=>n.retryRevision)])).digest('hex'):undefined;
    return [{batchId,title:batch.title,message:batch.message,authorizedAt:batch.authorizedAt,recipients,stamp}];
  });
  if(retry && !history.length)throw new NotFoundException();
  return {result:{classId,ordinal,courseId,kind,history},classRevision};
}

export async function retryDeliveries(m:Models,s:ClientSession,path:GradebookPath,owner:string,input:NoticeRetry){
  const {result,classRevision}=await noticeHistory(m,s,path,owner,input,input);
  const batch=result.history[0];
  if(input.confirmed!==true || !batch.stamp || batch.stamp!==input.stamp)throw stale();
  const lock=await m.classes.updateOne({_id:path.classId,institutionId:path.id,academicYear:Number(path.year),
    revision:classRevision},{$inc:{revision:1}},{session:s});
  if(!lock.matchedCount)throw stale();
  const now=new Date();
  const retryRevision=randomUUID();
  const pushIds:string[]=[];
  let inboxCount=0;
  for(const row of batch.recipients){
    if(!row.retryInbox && !row.retryPush)continue;
    const updated=await m.notifications.updateOne({_id:row.id,notificationBatchId:input.batchId,
      courseId:input.courseId,status:row.inbox,...(row.retryPush?{pushStatus:row.push}:{})},
      {$set:{retriedAt:now,retryRevision,...(row.retryInbox?{status:'delivered',deliveredAt:now}:{}),
        ...(row.retryPush?{pushStatus:'pending'}:{})}},{session:s});
    if(!updated.modifiedCount)throw stale();
    if(row.retryInbox)inboxCount++;
    if(row.retryPush)pushIds.push(row.id);
  }
  return {pushIds,inboxCount,affected:batch.recipients.filter(r=>r.retryInbox || r.retryPush).length};
}
