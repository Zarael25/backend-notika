import { defineSchema } from '../../../database/define-schema';
import { text, optionalText, integer, flag, date, choice, ref, id } from '../../../database/fields';

import { Schema } from 'mongoose';
import { levels, shifts } from '../../courses/schemas/course.schema';

const courseState = new Schema({
  level: choice(...levels), grade: {...integer,max:6}, section: {...text,maxlength:4},
  shift: choice(...shifts), active: flag,
}, {_id:false,versionKey:false,strict:'throw'});

const embeddedOptions = {_id:false,versionKey:false,strict:'throw'} as const;
const term = new Schema({practice:integer,exam:integer},embeddedOptions);
const block = new Schema({code:text,name:text,subjectIds:{type:[id],default:undefined}},embeddedOptions);
const academicState = new Schema({
  revision:{...integer,min:0}, name:optionalText, color:optionalText, active:Boolean,
  subjectId:ref('subjects',false), teacherId:ref('teachers',false),
  courseIds:{type:[id],default:undefined}, terms:{type:[term],default:undefined},
  blocks:{type:[block],default:undefined},
},embeddedOptions);

export const auditEventSchema = defineSchema('auditEvents', {
  institutionId: ref('institutions', false),
  academicYear: { ...integer, required:false, min:1000, max:9999 },
  ordinal: {...integer,required:false,max:3},
  affectedCount: {...integer,min:0,required:false},
  academicBefore: academicState,
  academicAfter: academicState,
  courseBefore: courseState,
  courseAfter: courseState,
  classId: ref('classes', false),
  actorMembershipId: ref('memberships', false),
  actorUserId: ref('users', false),
  actorRole: { type: String, enum: ['owner', 'assistant', 'student'] },
  service: optionalText,
  action: text,
  target: { collection: text, documentId: id },
  status: choice('success', 'failed', 'denied'),
  createdAt: date,
  permissions: { type: [String], enum: ['compareGrades', 'prepareAdjustments'], default: undefined },
}, (d, requireRule) => {
  requireRule(Boolean(d.actorUserId || d.actorMembershipId) !== Boolean(d.service), 'actorUserId');
});
