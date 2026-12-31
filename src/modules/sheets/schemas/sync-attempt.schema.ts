import { defineSchema } from '../../../database/define-schema';
import { text, points, integer, choice, ref } from '../../../database/fields';

const gradeId = ref('grades');

export const syncAttemptSchema = defineSchema('syncAttempts', {reviewItemId:ref('reviewItems'),gradeId,revision:integer,sheetMappingId:ref('sheetMappings'),
    mappingVersion:integer,operationId:text,attemptNumber:integer,studentCode:text,cell:{...text,match:/^[A-Z]+[1-9]\d*$/},
    actorUserId:ref('users',false),startedAt:Date,reauthenticatedAt:Date,unchanged:Boolean,
    sentScore:points,readScore:{type:Number,validate:Number.isFinite},status:choice('started','written','verified','failed','unknown','mismatch'),
    writtenAt:Date,verifiedAt:Date}, (d, requireRule) => {
  if (d.status==='verified') requireRule(d.writtenAt && d.verifiedAt && d.verifiedAt>=d.writtenAt &&
    d.sentScore===d.readScore,'verifiedAt');
});
