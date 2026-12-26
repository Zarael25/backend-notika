import { defineSchema } from '../../../database/define-schema';
import { integer, choice, ref } from '../../../database/fields';

const gradeId = ref('grades');

const actor = ref('memberships',false);

export const reviewItemSchema = defineSchema('reviewItems', {reviewBatchId:ref('reviewBatches'),gradeHistoryId:ref('gradeHistory'),gradeId,revision:integer,
    decision:choice('pending','approved','rejected','superseded'),decidedBy:actor,decidedAt:Date}, (d, requireRule) => {
  if (['approved','rejected'].includes(d.decision)) requireRule(d.decidedBy && d.decidedAt,'decision');
});
