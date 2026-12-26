import { defineSchema } from '../../../database/define-schema';
import { text, flag, integer } from '../../../database/fields';

export const institutionSchema = defineSchema('institutions', {name:text,active:flag,settings:{timeZone:text,activeAcademicYear:integer,
    reviewTime:{...text,match:/^([01]\d|2[0-3]):[0-5]\d$/},automationEnabled:flag}});
