import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, date, points, integer, choice, ref } from '../../../database/fields';

const gradeId = ref('grades');

const actor = ref('memberships',false);

const result = choice('graded','notSubmitted','copied','pendingGrade');

export const gradeHistorySchema = defineSchema('gradeHistory', {gradeId,revision:integer,sequence:integer,previousScore:{type:Number,min:1,validate:(n:number|null)=>n===null || Number.isFinite(n)},score:{...points,required:false},
    result,reason:text,action:choice('proposed','approved','rejected','superseded','written','readFailed','verified','published','failed'),
    actorMembershipId:actor,actorUserId:ref('users',false),actorRole:{...choice('owner','assistant'),required:false},service:optionalText,createdAt:date,importRowId:ref('importRows',false),
    syncAttemptId:ref('syncAttempts',false),publicationVersion:{...integer,required:false}}, (d, requireRule) => {
  requireRule(d.result==='pendingGrade'?d.score==null && d.action==='proposed':d.score!=null,'score');
  if (d.action==='published') requireRule(d.publicationVersion && d.syncAttemptId,'publicationVersion');
  if (d.result==='copied') requireRule(d.score===2,'score');
  if (d.result==='notSubmitted') requireRule(d.score===1,'score');
  requireRule([d.actorUserId,d.actorMembershipId,d.service].filter(Boolean).length===1,'actorMembershipId');
});

