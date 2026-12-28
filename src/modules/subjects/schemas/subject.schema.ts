import { defineSchema } from '../../../database/define-schema';
import { text, flag, ref, optionalBlock, integer, optionalText } from '../../../database/fields';

export const defaultSubjectColor = '#7C3AED';
export const subjectSchema = defineSchema('subjects', {
  institutionId: { ...ref('institutions'), immutable: true },
  name: text,
  nameKey: optionalText,
  revision: { ...integer, required: false },
  // Existing records without a color use the fallback in the read model.
  color: { type: String, trim: true, uppercase: true, validate: (color: string) => /^#[0-9A-F]{6}$/.test(color) },
  assignmentRevision: { ...integer, required: false },
  specialtyBlockCode: optionalBlock,
  active: { ...flag, default: true },
});
