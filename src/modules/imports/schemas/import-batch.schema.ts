import { defineSchema } from '../../../database/define-schema';
import { text, embedded, ref, optionalText, date, choice, period } from '../../../database/fields';

const count={type:Number,min:0,required:true,validate:Number.isSafeInteger};
const summary=embedded({ordinal:count,activities:count,created:count,changed:count,unchanged:count,
    conflicts:count,excluded:count,pending:count,renamed:count});
export const importBatchSchema = defineSchema('importBatches', {...period,requestId:text,
    ownerId:ref('users',false),fingerprint:optionalText,summary,source:choice('classroom'),startedAt:date,
    status:choice('pending','running','completed','failed')});
