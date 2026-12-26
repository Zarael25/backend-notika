import { defineSchema } from '../../../database/define-schema';
import { choice, ref, versionList } from '../../../database/fields';

export const notificationSchema = defineSchema('notifications', {notificationBatchId:ref('notificationBatches'),userId:ref('users'),
    gradeVersions:{...versionList,required:false},status:choice('pending','delivered','failed','read'),
    deliveredAt:Date,readAt:Date});
