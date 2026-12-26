import { defineSchema } from '../../../database/define-schema';
import { text, date, points, choice, ref } from '../../../database/fields';

export const importRowSchema = defineSchema('importRows', {importBatchId:ref('importBatches'),assessmentId:ref('assessments',false),
    classEnrollmentId:ref('classEnrollments',false),externalSubmissionId:text,score:{...points,required:false},
    maxScore:points,status:choice('matched','unmatched','ambiguous','ignored','invalid'),readAt:date}, (d, requireRule) => {
  if (d.score!=null) requireRule(d.score<=d.maxScore,'score');
  if (d.status==='matched') requireRule(d.assessmentId && d.classEnrollmentId,'status');
});
