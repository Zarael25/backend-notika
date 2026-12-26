import { defineSchema } from '../../../database/define-schema';
import { date, points, integer, choice, ref, embedded } from '../../../database/fields';

const seat = ref('classEnrollments');

const result = choice('graded','notSubmitted');

const original = embedded({score:points,importRowId:ref('importRows')});

const draft = embedded({score:points,revision:integer,gradeHistoryId:ref('gradeHistory'),
  source:choice('manual','classroom'),status:choice('pending','approved','syncing','failed')});

const published = embedded({score:points,result,version:integer,revision:integer,
  syncAttemptId:ref('syncAttempts'),publishedAt:date});

export const gradeSchema = defineSchema('grades', {assessmentId:{...ref('assessments'),immutable:true},classEnrollmentId:{...seat,immutable:true},
    assignmentStatus:choice('assigned','unassigned'),revision:{...integer,required:false},
    original,draft,published,hasDiscrepancy:Boolean,latestSyncAttemptId:ref('syncAttempts',false),
    approvedReviewItemId:ref('reviewItems',false)}, (d, requireRule) => {
  if (d.assignmentStatus==='unassigned') requireRule(!d.published && !d.original && !d.draft,'assignmentStatus');
  if (d.published) {
    requireRule(d.published.revision<=d.revision && d.published.version<=d.published.revision,'revision');
    requireRule(d.published.result!=='notSubmitted'||d.published.score===1,'published');
  }
  if (d.draft) requireRule(d.draft.revision===d.revision && (!d.published || d.draft.revision>d.published.revision),'draft');
});
