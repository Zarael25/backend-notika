import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { calendar } from '../periods/periods.service';

type Models = DatabaseService['models'];

export async function requireCourseYear(models: Models, session: ClientSession,
  institutionId: string, academicYear: number) {
  const school = await models.institutions.findOne({ _id: institutionId, active: true }).session(session);
  if (!school) throw new NotFoundException();
  const rows = await models.periods.find({ institutionId }).session(session);
  const result = calendar(rows.map(p => ({
    _id: p._id, academicYear: p.academicYear, ordinal: p.ordinal, isCurrent: p.isCurrent,
  })), school.settings.activeAcademicYear ?? null, school.revision ?? 0);
  if (!result.years.some(year => year.academicYear === academicYear)) throw new NotFoundException();
  return result.activeAcademicYear;
}

// Call before changing level, grade, section or shift, or removing a course.
// Inactive references also belong to the academic history.
export async function requireUnlinkedCourse(models: Models, session: ClientSession, courseId: string) {
  if (await models.classes.exists({ courseIds: courseId }).session(session) ||
      await models.enrollments.exists({ courseId }).session(session) ||
      await models.sheetMappings.exists({ courseId }).session(session)) {
    throw new ConflictException();
  }
}
