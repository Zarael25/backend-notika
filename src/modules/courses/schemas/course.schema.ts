import { defineSchema } from '../../../database/define-schema';
import { text, flag, integer, ref } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

export const courseSchema = defineSchema('courses', {...annual,level:text,grade:integer,section:text,shift:text,active:flag});
