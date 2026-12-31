import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, flag, points, id, period, ref, distinct } from '../../../database/fields';

export const assessmentSchema = defineSchema('assessments', {...period,categoryId:id,code:text,title:text,maxScore:points,externalId:optionalText,archivedExternalId:optionalText,sourceMax:{...points,required:false},active:flag,
  excludedSeats:{type:[ref('classEnrollments')],default:undefined,validate:distinct}});
