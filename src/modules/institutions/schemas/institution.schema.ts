import { defineSchema } from '../../../database/define-schema';
import { text, flag, integer, optionalText, blockCode, embedded, list } from '../../../database/fields';

export const departments = ['Beni','Chuquisaca','Cochabamba','La Paz','Oruro','Pando','Potosí','Santa Cruz','Tarija'];
export const institutionSchema = defineSchema('institutions', {
  name: { ...text, maxlength: 120 },
  sie: { ...optionalText, uppercase: true, maxlength: 32 },
  department: { ...optionalText, enum: departments },
  town: { ...optionalText, maxlength: 90 },
  address: { ...optionalText, maxlength: 180 },
  logo: { ...optionalText, maxlength: 90000 },
  revision: { ...integer, required: false },
  active: flag,
  blocksRevision: { ...integer, required: false },
  exclusiveBlocks: {
    ...list(embedded({code: blockCode, name: text}), 'code', 0),
    required: false,
  },
  settings: {
    timeZone: text, activeAcademicYear: { ...integer, required: false },
    reviewTime: { ...text, match: /^([01]\d|2[0-3]):[0-5]\d$/ }, automationEnabled: flag,
  },
});
