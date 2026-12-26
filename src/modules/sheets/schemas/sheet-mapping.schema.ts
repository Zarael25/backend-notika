import { defineSchema } from '../../../database/define-schema';
import { text, flag, integer, ref, embedded, list, period, distinct } from '../../../database/fields';

const column = embedded({assessmentId:ref('assessments'),column:{...text,match:/^[A-Z]+$/},expectedHeader:text});

export const sheetMappingSchema = defineSchema('sheetMappings', {...period,courseId:ref('courses'),version:integer,spreadsheetRef:text,sheetRef:text,
    studentCodeColumn:{...text,match:/^[A-Z]+$/},columns:list(column,'assessmentId'),active:flag}, (d, requireRule) => {
  requireRule(distinct([d.studentCodeColumn,...(d.columns??[]).map((c:any)=>c.column)]),'columns');
});
