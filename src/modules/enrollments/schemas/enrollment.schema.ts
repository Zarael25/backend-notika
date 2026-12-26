import { defineSchema } from '../../../database/define-schema';
import { choice, ref } from '../../../database/fields';

const studentMembershipId = ref('memberships');

const status = choice('active','inactive','transferred','withdrawn');

export const enrollmentSchema = defineSchema('enrollments', {courseId:ref('courses'),studentMembershipId,status});
