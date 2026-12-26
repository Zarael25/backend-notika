import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, date, choice, ref, id } from '../../../database/fields';

export const auditEventSchema = defineSchema('auditEvents', {
  institutionId: ref('institutions', false),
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
