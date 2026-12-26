import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, flag, points, id, period } from '../../../database/fields';

export const assessmentSchema = defineSchema('assessments', {...period,categoryId:id,code:text,title:text,maxScore:points,externalId:optionalText,active:flag});
