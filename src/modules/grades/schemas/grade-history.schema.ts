import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, date, points, integer, choice, ref } from '../../../database/fields';

const gradeId = ref('grades');

const actor = ref('memberships',false);

const result = choice('graded','notSubmitted');

export const gradeHistorySchema = defineSchema('gradeHistory', {gradeId,revision:integer,sequence:integer,previousScore:{type:Number,min:1,validate:(n:number|null)=>n===null || Number.isFinite(n)},score:points,
    result,reason:text,action:choice('proposed','approved','rejected','superseded','written','readFailed','verified','published','failed'),
    actorMembershipId:actor,service:optionalText,createdAt:date,importRowId:ref('importRows',false),
    syncAttemptId:ref('syncAttempts',false),publicationVersion:{...integer,required:false}}, (d, requireRule) => {
  if (d.action==='published') requireRule(d.publicationVersion && d.syncAttemptId,'publicationVersion');
  if (d.result==='notSubmitted') requireRule(d.score===1,'score');
  requireRule(Boolean(d.actorMembershipId)!==Boolean(d.service),'actorMembershipId');
});

