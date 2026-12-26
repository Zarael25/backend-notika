import { defineSchema } from '../../../database/define-schema';
import { flag, integer, ref } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

export const periodSchema = defineSchema('periods', {...annual,ordinal:{...integer,max:3},isCurrent:flag});
