import { defineSchema } from '../../../database/define-schema';
import { flag, ref, text, integer } from '../../../database/fields';

// A staff record does not grant access. A future account can be linked separately.
export const teacherSchema = defineSchema('teachers', {
  institutionId: { ...ref('institutions'), immutable: true },
  displayName: { ...text, maxlength: 160 },
  userId: ref('users', false),
  revision: { ...integer, default: 1 },
  active: { ...flag, default: true },
});
