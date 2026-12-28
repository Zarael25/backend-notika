import { defineSchema } from '../../../database/define-schema';
import { choice, text, flag, integer, ref } from '../../../database/fields';

export const levels = ['initial', 'primary', 'secondary'] as const;
export const shifts = ['morning', 'afternoon', 'night'] as const;

export const courseSchema = defineSchema('courses', {
  institutionId: { ...ref('institutions'), immutable: true },
  academicYear: { ...integer, min: 1000, max: 9999, immutable: true },
  level: choice(...levels),
  grade: { ...integer, max: 6 },
  section: { ...text, uppercase: true, maxlength: 4 },
  shift: choice(...shifts),
  assignmentRevision: { ...integer, required: false },
  active: { ...flag, default: true },
}, (course, requireRule) => {
  requireRule(course.level !== 'initial' || course.grade <= 2, 'grade');
});
