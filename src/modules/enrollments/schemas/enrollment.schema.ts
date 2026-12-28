import { Schema } from 'mongoose';
import { defineSchema } from '../../../database/define-schema';
import { choice, ref, integer, date } from '../../../database/fields';

const studentMembershipId = ref('memberships');

const status = choice('active','inactive','transferred','withdrawn');

const transfer = new Schema({fromCourseId:ref('courses'),at:date,revision:integer},{_id:false,versionKey:false,strict:'throw'});

export const enrollmentSchema = defineSchema('enrollments', {courseId:ref('courses'),studentMembershipId,status,
  transfers:{type:[transfer],default:undefined},listNumber:{...integer,required:false}});
