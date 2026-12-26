import { defineSchema } from '../../../database/define-schema';
import { flag, choice, ref, list } from '../../../database/fields';

const institutionId = ref('institutions');

export const membershipSchema = defineSchema('memberships', {institutionId,userId:ref('users'),roles:list(choice('admin','assistant','student')),active:flag});
