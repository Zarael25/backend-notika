import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, optionalBlock, flag, date, points, integer, choice, ref, id, embedded, list, distinct } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

const grant = embedded({
  membershipId:ref('memberships'), permissions:list(choice('compareGrades','prepareAdjustments')),
  grantedBy:ref('memberships',false), grantedByUserId:ref('users',false), grantedAt:date,
});
grant.pre('validate',function(){
  if (Boolean(this.get('grantedBy')) === Boolean(this.get('grantedByUserId')))
    this.invalidate('grantedByUserId','Expected one grant author');
});

const category = embedded({
  categoryId:id, code:choice('practice','exam'), name:text, maxPoints:points, active:flag,
  averageVisible:{...flag,default:false}, averagePublishedBy:ref('memberships',false), averagePublishedAt:Date,
});
category.pre('validate', function() {
  if (this.get('averageVisible') && !(this.get('averagePublishedAt') && this.get('averagePublishedBy')))
    this.invalidate('averageVisible','Missing authorization');
});

const term = embedded({periodId:ref('periods'),categories:list(category,'code',2)});

// Match the parent during transaction rollback. Strict subdocuments have no __v field.
for (const schema of [grant,category,term]) schema.set('versionKey',false);

export const classSchema = defineSchema('classes', {...annual,subjectId:ref('subjects'),courseIds:list(ref('courses')),
    teacherId:ref('teachers',false), teacherMembershipId:ref('memberships',false),
    specialtyBlockCode:optionalBlock,classroomCourseId:optionalText,grants:list(grant,'membershipId',0),
    gradingTerms:{...list(term,'periodId'),validate:(terms:any[])=>terms.length===3 &&
      distinct(terms.map(t=>t.periodId)) && distinct(terms.flatMap(t=>t.categories.map((c:any)=>c.categoryId)))},
    revision:integer}, (row, requireRule) => {
  // Preserve historical classes while keeping a single responsible teacher.
  requireRule(Boolean(row.teacherId) !== Boolean(row.teacherMembershipId), 'teacherId');
});
