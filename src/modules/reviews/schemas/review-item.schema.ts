import { defineSchema } from '../../../database/define-schema';
import { integer, choice, ref } from '../../../database/fields';

const gradeId = ref('grades');

const actor = ref('memberships',false);

export const reviewItemSchema = defineSchema('reviewItems', {reviewBatchId:ref('reviewBatches'),gradeHistoryId:ref('gradeHistory'),gradeId,revision:integer,
    decision:choice('pending','approved','rejected','superseded'),decidedBy:actor,ownerUserId:ref('users',false),decidedAt:Date,
    fingerprint:{type:String,match:/^[a-f0-9]{64}$/},cell:{type:String,match:/^[G-KM-S][1-9][0-9]*$/},
    tabId:{type:Number,min:0,validate:Number.isSafeInteger},fileId:String,studentCode:String,score:Number}, (d, requireRule) => {
  if (['approved','rejected'].includes(d.decision)) requireRule((Boolean(d.decidedBy)!==Boolean(d.ownerUserId)) && d.decidedAt,'decision');
  if(d.ownerUserId)requireRule(d.fingerprint && d.cell && d.tabId!=null && d.fileId && d.studentCode && d.score>=1,'fingerprint');
});
