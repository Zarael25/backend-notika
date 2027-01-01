import { defineSchema } from '../../../database/define-schema';
import { choice, ref, versionList } from '../../../database/fields';

export const notificationSchema = defineSchema('notifications', {
  notificationBatchId:ref('notificationBatches'),userId:ref('users'),
  kind:{...choice('grades','announcement'),required:false},
  classEnrollmentId:ref('classEnrollments',false),courseId:ref('courses',false),
  gradeVersions:{...versionList,required:false},
  pushStatus:{...choice('pending','processing','skipped','simulated','accepted','uncertain','failed','unregistered'),required:false},
  pushAttemptedAt:Date, retryRevision:String, retriedAt:Date,
  status:choice('pending','delivered','failed','read'),deliveredAt:Date,readAt:Date,
},(d,requireRule)=>{
  if([d.kind,d.classEnrollmentId,d.courseId].every(v=>v===undefined))return;
  for(const field of ['kind','classEnrollmentId','courseId'])requireRule(d[field],field);
  requireRule(d.kind==='grades'?d.gradeVersions?.length>0:d.gradeVersions===undefined,'gradeVersions');
  const delivered=d.status==='delivered' || d.status==='read';
  requireRule(delivered===Boolean(d.deliveredAt),'deliveredAt');
  requireRule((d.status==='read')===Boolean(d.readAt) && (!d.readAt || d.readAt>=d.deliveredAt),'readAt');
});
