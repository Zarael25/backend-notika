import { defineSchema } from '../../../database/define-schema';
import { optionalText, date, integer, choice, ref } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

const studentMembershipId = ref('memberships');

const status = choice('active','inactive','transferred','withdrawn');

export const classEnrollmentSchema = defineSchema('classEnrollments', {...annual,classId:ref('classes'),enrollmentId:ref('enrollments'),studentMembershipId,
    specialtyBlockCode:optionalText,status,startsAt:date,endsAt:Date});
