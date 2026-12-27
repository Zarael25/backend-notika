import { defineSchema } from '../../../database/define-schema';
import { optionalBlock, date, integer, choice, ref } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

const studentMembershipId = ref('memberships');

const status = choice('active','inactive','transferred','withdrawn');

export const classEnrollmentSchema = defineSchema('classEnrollments', {...annual,classId:ref('classes'),enrollmentId:ref('enrollments'),studentMembershipId,
    specialtyBlockCode:optionalBlock,status,startsAt:date,endsAt:Date});
