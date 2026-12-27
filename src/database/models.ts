import { Connection } from 'mongoose';
import { institutionSchema } from '../modules/institutions/schemas/institution.schema';
import { userSchema } from '../modules/users/schemas/user.schema';
import { membershipSchema } from '../modules/users/schemas/membership.schema';
import { courseSchema } from '../modules/courses/schemas/course.schema';
import { teacherSchema } from '../modules/teachers/schemas/teacher.schema';
import { subjectSchema } from '../modules/subjects/schemas/subject.schema';
import { periodSchema } from '../modules/periods/schemas/period.schema';
import { classSchema } from '../modules/classes/schemas/class.schema';
import { enrollmentSchema } from '../modules/enrollments/schemas/enrollment.schema';
import { classEnrollmentSchema } from '../modules/enrollments/schemas/class-enrollment.schema';
import { assessmentSchema } from '../modules/assessments/schemas/assessment.schema';
import { importBatchSchema } from '../modules/imports/schemas/import-batch.schema';
import { importRowSchema } from '../modules/imports/schemas/import-row.schema';
import { gradeSchema } from '../modules/grades/schemas/grade.schema';
import { gradeHistorySchema } from '../modules/grades/schemas/grade-history.schema';
import { averagePublicationSchema } from '../modules/grades/schemas/average-publication.schema';
import { reviewBatchSchema } from '../modules/reviews/schemas/review-batch.schema';
import { reviewItemSchema } from '../modules/reviews/schemas/review-item.schema';
import { sheetMappingSchema } from '../modules/sheets/schemas/sheet-mapping.schema';
import { syncAttemptSchema } from '../modules/sheets/schemas/sync-attempt.schema';
import { notificationBatchSchema } from '../modules/notifications/schemas/notification-batch.schema';
import { notificationSchema } from '../modules/notifications/schemas/notification.schema';
import { deviceSchema } from '../modules/notifications/schemas/device.schema';
import { auditEventSchema } from '../modules/audit/schemas/audit-event.schema';

const schemas = [
  institutionSchema,
  userSchema,
  membershipSchema,
  courseSchema,
  subjectSchema,
  teacherSchema,
  periodSchema,
  classSchema,
  enrollmentSchema,
  classEnrollmentSchema,
  assessmentSchema,
  importBatchSchema,
  importRowSchema,
  gradeSchema,
  gradeHistorySchema,
  averagePublicationSchema,
  reviewBatchSchema,
  reviewItemSchema,
  sheetMappingSchema,
  syncAttemptSchema,
  notificationBatchSchema,
  notificationSchema,
  deviceSchema,
  auditEventSchema,
];

export function registerModels(connection: Connection) {
  for (const schema of schemas) {
    const name = schema.options.collection!;
    if (!connection.models[name]) connection.model(name, schema, name);
  }
  return connection.models;
}
