import {BadRequestException,ConflictException} from '@nestjs/common';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath,NoticeInput,ConfirmNotice} from '../classes/class.dto';
import {gradeNotice} from './notice-rules';
import {noticeRecords} from './notice-records';
import {resolveRecipients} from './recipients';
import {labChannel,availableAndroid} from './push';

type Models=DatabaseService['models'];
// A restart invalidates unsaved previews. A committed request can still be replayed.
const reviewKey=randomBytes(32);
const stale=():never=>{throw new ConflictException({code:'staleNotice'});};

function intent(path:GradebookPath,owner:string,input:NoticeInput,requestId:string){
  if(input.kind==='grades' && (input.title!==undefined || input.message!==undefined))throw new BadRequestException();
  if(input.kind==='announcement' && (input.activityId || !input.title?.trim() || !input.message?.trim()))
    throw new BadRequestException();
  return JSON.stringify([owner,path.id,path.year,path.classId,path.ordinal,requestId,input.kind,
    input.courseId,input.activityId,[...input.userIds].sort(),input.includePush,input.title?.trim(),input.message?.trim()]);
}

async function review(m:Models,s:ClientSession,path:GradebookPath,owner:string,input:NoticeInput,requestId:string){
  const payload=intent(path,owner,input,requestId);
  const channel=labChannel(m);
  if(channel && input.includePush && (!await availableAndroid(m) ||
    (input.kind!=='announcement' && !(input.kind==='grades' && (channel.verified || channel.gradePilot))) || input.userIds.length!==1 ||
    input.userIds[0]!==channel.userId))throw new BadRequestException();
  const {view,targets,verifiedGrades,withoutPending,classRevision}=await resolveRecipients(m,s,path,input,owner);
  // The owner can inspect upcoming rosters, but students cannot open future terms.
  if(view.ordinal>view.currentOrdinal)throw new ConflictException({code:'futureNoticePeriod'});
  const selected=new Set(input.userIds);
  const recipients=view.recipients.filter(p=>selected.has(p.userId))
    .map(p=>({...p,activityIds:[...p.activityIds].sort()}));
  const included=new Set(recipients.map(p=>p.userId));
  const exclusions=[...selected].sort().filter(id=>!included.has(id)).map(userId=>({
    userId,reason:withoutPending.includes(userId)?'noPendingGrades':'ineligible',
  }));
  const content=input.kind==='grades'?gradeNotice(view.subject):{title:input.title!.trim(),message:input.message!.trim()};
  const plan={classId:view.classId,periodId:view.periodId,subject:view.subject,kind:input.kind,...content,
    includePush:input.includePush,targets:targets.filter(t=>selected.has(t.userId))};
  const activities=view.activities.filter(a=>recipients.some(p=>p.activityIds.includes(a.id)));
  const courses=view.courses.filter(c=>recipients.some(p=>p.courseId===c.id));
  const byId=(a:{id:string},b:{id:string})=>a.id.localeCompare(b.id);
  const snapshot=JSON.stringify([payload,plan,[...recipients].sort((a,b)=>a.userId.localeCompare(b.userId)),
    exclusions,[...activities].sort(byId),[...courses].sort(byId)]);
  const stamp=createHmac('sha256',reviewKey).update(snapshot).digest('hex');
  const preview={classId:view.classId,ordinal:view.ordinal,subject:view.subject,kind:input.kind,...content,
    channels:input.includePush?['inbox','push']:['inbox'],courses,activities,recipients,exclusions,
    recipientCount:recipients.length,pendingCount:plan.targets.reduce((n,t)=>n+t.gradeVersions.length,0),
    ...(recipients.length?{requestId,stamp}:{})};
  return {preview,plan,verifiedGrades,classRevision};
}

export async function previewDispatch(m:Models,s:ClientSession,path:GradebookPath,owner:string,input:NoticeInput){
  return (await review(m,s,path,owner,input,randomBytes(16).toString('hex'))).preview;
}

export async function confirmDispatch(m:Models,s:ClientSession,path:GradebookPath,owner:string,input:ConfirmNotice,
  checkOwner:()=>Promise<void>){
  if(input.confirmed!==true)throw new BadRequestException();
  const {requestId,stamp}=input;
  const confirmationHash=createHash('sha256').update(intent(path,owner,input,requestId)).update(stamp).digest('hex');
  const prior=await m.notificationBatches.findOne({adminId:owner,requestId}).session(s);
  if(prior){
    if(prior.authorType!=='owner' || prior.confirmationHash!==confirmationHash)
      throw new ConflictException({code:'noticeRequestConflict'});
    const recipientCount=await m.notifications.countDocuments({notificationBatchId:prior._id}).session(s);
    await checkOwner();
    return {batchId:String(prior._id),requestId,recipientCount,deliveredAt:prior.authorizedAt,
      pushRequested:prior.channels.includes('push'),replayed:true};
  }
  const {preview,plan,verifiedGrades,classRevision}=await review(m,s,path,owner,input,requestId);
  if(!preview.stamp || !/^[a-f0-9]{64}$/.test(stamp) ||
    !timingSafeEqual(Buffer.from(stamp,'hex'),Buffer.from(preview.stamp,'hex')))return stale();
  await checkOwner();
  // Serialize competing sends and publications on the same class. MongoDB retries
  // a write conflict with a fresh transaction snapshot and rechecks the targets.
  const lock=await m.classes.updateOne({_id:path.classId,institutionId:path.id,academicYear:Number(path.year),
    revision:classRevision},{$inc:{revision:1}},{session:s});
  if(lock.matchedCount!==1)return stale();
  const {batch,recipients}=noticeRecords({role:'owner',channel:'web',active:true,userId:owner},
    requestId,true,plan,plan,verifiedGrades);
  const deliveredAt=batch.authorizedAt;
  await m.notificationBatches.insertMany([{...batch,confirmationHash}],{session:s,ordered:true});
  await m.notifications.insertMany(recipients.map(r=>({...r,status:'delivered',deliveredAt,...(input.includePush?{pushStatus:'pending'}:{})})),{session:s,ordered:true});
  return {batchId:String(batch._id),requestId,recipientCount:recipients.length,deliveredAt,
    pushRequested:input.includePush,replayed:false};
}
