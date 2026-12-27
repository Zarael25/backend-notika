import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, integer, flag, date, choice, ref, id } from '../../../database/fields';

import { Schema } from 'mongoose';
import { levels, shifts } from '../../courses/schemas/course.schema';

const courseState = new Schema({
  level: choice(...levels), grade: {...integer,max:6}, section: {...text,maxlength:4},
  shift: choice(...shifts), active: flag,
}, {_id:false,versionKey:false,strict:'throw'});

export const auditEventSchema = defineSchema('auditEvents', {
  institutionId: ref('institutions', false),
  academicYear: { ...integer, required:false, min:1000, max:9999 },
  courseBefore: courseState,
  courseAfter: courseState,
  classId: ref('classes', false),
  actorMembershipId: ref('memberships', false),
  actorUserId: ref('users', false),
  actorRole: { type: String, enum: ['owner', 'assistant', 'student'] },
  service: optionalText,
  action: text,
  target: { collection: text, documentId: id },
  status: choice('success', 'failed', 'denied'),
  createdAt: date,
  permissions: { type: [String], enum: ['compareGrades', 'prepareAdjustments'], default: undefined },
}, (d, requireRule) => {
  requireRule(Boolean(d.actorUserId || d.actorMembershipId) !== Boolean(d.service), 'actorUserId');
});
