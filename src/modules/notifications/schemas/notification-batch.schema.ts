import { defineSchema } from '../../../database/define-schema';
import { text, date, choice, ref, list } from '../../../database/fields';

export const notificationBatchSchema = defineSchema('notificationBatches', {classId:ref('classes',false),adminId:ref('memberships'),requestId:text,
    channels:list(choice('inbox','push')),message:text,authorizedAt:date});
