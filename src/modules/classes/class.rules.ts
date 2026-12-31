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
export async function classSeats(models: Models, session: ClientSession,
  institutionId: Id, academicYear: number, classId: Id, courseId: Id, enrollmentIds: string[]) {
  const scope = { institutionId, academicYear };
  const group = await models.classes.findOne({ ...scope, _id: classId }).session(session);
  const rows = await models.enrollments.find({ _id: {$in:enrollmentIds}, courseId, status:'active' }).session(session);
  if (!group || rows.length!==enrollmentIds.length) throw new NotFoundException();
  if (!await models.institutions.exists({ _id: institutionId, active: true }).session(session) ||
      !await models.subjects.exists({ _id: group.subjectId, institutionId, active: true }).session(session))
    throw new NotFoundException();
  if (!group.courseIds.some((id: Id) => String(id) === String(courseId).toLowerCase()) ||
      !await models.courses.exists({ ...scope, _id: courseId, active: true }).session(session))
    throw new ConflictException();
  const ids=rows.map(row=>row.studentMembershipId);
  const members=await models.memberships.find({institutionId,_id:{$in:ids},roles:'student',active:true})
    .select('userId enrollmentRevision').session(session);
  if (members.length!==rows.length) throw new ConflictException();
  const count=await models.users.countDocuments({_id:{$in:members.map(member=>member.userId)},
    studentCode:{$exists:true},systemRole:{$exists:false},username:{$exists:false}}).session(session);
  if (count!==members.length) throw new NotFoundException();
  const code=group.specialtyBlockCode;
  const fields=rows.map(({_id:enrollmentId,studentMembershipId})=>({ ...scope, classId, enrollmentId, studentMembershipId,
    ...(code ? { specialtyBlockCode: code } : {}) }));
  return {fields,members,code};
}

export async function classSeat(models: Models, session: ClientSession,
  institutionId: Id, academicYear: number, classId: Id, enrollmentId: Id) {
  const enrollment=await models.enrollments.findById(enrollmentId).session(session);
  if (!enrollment) throw new NotFoundException();
  const {fields}=await classSeats(models,session,institutionId,academicYear,classId,enrollment.courseId,[String(enrollmentId)]);
  return fields[0];
}
