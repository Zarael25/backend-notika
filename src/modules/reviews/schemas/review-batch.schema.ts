import { defineSchema } from '../../../database/define-schema';
import { date, choice, ref } from '../../../database/fields';

export const reviewBatchSchema = defineSchema('reviewBatches', {classId:ref('classes'),mode:choice('manual','scheduled'),teacherMembershipId:ref('memberships'),
    createdAt:date,reauthenticatedAt:Date});
