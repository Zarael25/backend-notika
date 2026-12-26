import { defineSchema } from '../../../database/define-schema';
import { text, date, choice, period } from '../../../database/fields';

export const importBatchSchema = defineSchema('importBatches', {...period,requestId:text,source:choice('classroom'),startedAt:date,
    status:choice('pending','running','completed','failed')});
