import { defineSchema } from '../../../database/define-schema';
import { text, flag, ref } from '../../../database/fields';

const institutionId = ref('institutions');

export const subjectSchema = defineSchema('subjects', {institutionId,name:text,active:flag});
