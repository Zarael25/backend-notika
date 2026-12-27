import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';

type Models = DatabaseService['models'];
type Id = string | Types.ObjectId;
type Assignment = {
  institutionId: Id; academicYear: number; subjectId: Id; teacherId: Id; courseIds: Id[];
};

// Resolve the block on the server. A subsequent catalog change must not rewrite history.
export async function classAssignment(models: Models, session: ClientSession, input: Assignment) {
  const { institutionId, academicYear, subjectId, teacherId, courseIds } = input;
  await requireCourseYear(models, session, String(institutionId), academicYear);
  const active = { institutionId, active: true };
  const subject = await models.subjects.findOne({ ...active, _id: subjectId }).session(session);
  if (!subject || !await models.teachers.exists({ ...active, _id: teacherId }).session(session))
    throw new NotFoundException();
  if (!courseIds.length || await models.courses.countDocuments({
    ...active, academicYear, _id: { $in: courseIds },
  }).session(session) !== courseIds.length) throw new ConflictException();

  const code = subject.specialtyBlockCode;
  if (code && !await models.institutions.exists({
    _id: institutionId, active: true, 'exclusiveBlocks.code': code,
  }).session(session)) throw new ConflictException();
  return { institutionId, academicYear, subjectId, teacherId, courseIds,
    ...(code ? { specialtyBlockCode: code } : {}) };
}

// The annual enrollment supplies the student and parallel. The class supplies the block.
export async function classSeat(models: Models, session: ClientSession,
  institutionId: Id, academicYear: number, classId: Id, enrollmentId: Id) {
  const scope = { institutionId, academicYear };
  const group = await models.classes.findOne({ ...scope, _id: classId }).session(session);
  const enrollment = await models.enrollments.findOne({ _id: enrollmentId, status: 'active' }).session(session);
  if (!group || !enrollment) throw new NotFoundException();
  if (!await models.institutions.exists({ _id: institutionId, active: true }).session(session) ||
      !await models.subjects.exists({ _id: group.subjectId, institutionId, active: true }).session(session))
    throw new NotFoundException();
  const { courseId, studentMembershipId } = enrollment;
  if (!group.courseIds.some((id: Id) => String(id) === String(courseId)) ||
      !await models.courses.exists({ ...scope, _id: courseId, active: true }).session(session) ||
      !await models.memberships.exists({ institutionId, _id: studentMembershipId,
        roles: 'student', active: true }).session(session)) throw new ConflictException();
  const code = group.specialtyBlockCode;
  return { ...scope, classId, enrollmentId, studentMembershipId,
    ...(code ? { specialtyBlockCode: code } : {}) };
}
