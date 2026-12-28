import { defineSchema } from '../../../database/define-schema';
import { integer, flag, choice, ref, list } from '../../../database/fields';

const institutionId = ref('institutions');

export const membershipSchema = defineSchema('memberships', {institutionId,userId:ref('users'),enrollmentRevision:{...integer,required:false},roles:list(choice('admin','assistant','student')),active:flag});
