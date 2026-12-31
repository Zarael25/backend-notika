import { defineSchema } from '../../../database/define-schema';
import { date, choice, ref } from '../../../database/fields';

export const reviewBatchSchema = defineSchema('reviewBatches', {classId:ref('classes'),mode:choice('manual','scheduled'),teacherMembershipId:ref('memberships',false),ownerUserId:ref('users',false),periodId:ref('periods',false),
    createdAt:date,reauthenticatedAt:Date},(d,requireRule)=>{
  requireRule(Boolean(d.teacherMembershipId)!==Boolean(d.ownerUserId),'ownerUserId');
  if(d.ownerUserId)requireRule(d.periodId,'periodId');
});
