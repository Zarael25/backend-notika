import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';
import type { RegistrationInput, RosterPath } from './class.dto';
import { classSeat } from './class.rules';

export async function register(m:DatabaseService['models'],session:ClientSession,path:RosterPath,input:RegistrationInput) {
  const {id:institutionId,classId,courseId}=path;
  const academicYear=Number(path.year);
  const {enrollmentId,revision,action}=input;
  await requireCourseYear(m,session,institutionId,academicYear);
  if (!await m.enrollments.exists({_id:enrollmentId,courseId,status:'active'}).session(session))
    throw new NotFoundException();
  const fields=await classSeat(m,session,institutionId,academicYear,classId,enrollmentId);
  const {studentMembershipId,specialtyBlockCode}=fields;
  const member=await m.memberships.findById(studentMembershipId).session(session);
  if (!member || (member.enrollmentRevision ?? 0)!==revision || input.confirmed!==true)
    throw new ConflictException();
  if (!await m.users.exists({_id:member.userId,studentCode:{$exists:true},systemRole:{$exists:false},
    username:{$exists:false}}).session(session)) throw new NotFoundException();

  const now=new Date();
  const seat=await m.classEnrollments.findOne({classId,enrollmentId}).session(session);
  if (seat && (String(seat.institutionId)!==institutionId.toLowerCase() || seat.academicYear!==academicYear ||
      !seat.studentMembershipId.equals(studentMembershipId) || seat.specialtyBlockCode!==specialtyBlockCode))
    throw new ConflictException();
  if (action==='withdraw') {
    if (!seat || seat.status!=='active' || seat.startsAt>now || (seat.endsAt && seat.endsAt<=now))
      throw new ConflictException();
    seat.status='withdrawn';
    seat.endsAt=now;
  } else {
    if (seat && (seat.startsAt>now || (seat.status==='active' && (!seat.endsAt || seat.endsAt>now))))
      throw new ConflictException();
    if (specialtyBlockCode) {
      const block={institutionId,academicYear,studentMembershipId,specialtyBlockCode,status:'active'};
      if (await m.classEnrollments.exists({...block,$or:[{endsAt:null},{endsAt:{$gt:now}}]}).session(session))
        throw new ConflictException();
      // Release expired reservations before applying the partial unique index.
      await m.classEnrollments.updateMany({...block,endsAt:{$lte:now}},{$set:{status:'inactive'}},{session});
    }
  }
  // Serialize against annual transfers and concurrent changes from another class.
  await m.memberships.updateOne({_id:studentMembershipId},{$inc:{enrollmentRevision:1}},{session});
  const result=seat ?? new m.classEnrollments(fields);
  if (action==='enroll') {
    result.status='active';
    result.startsAt=now;
    result.endsAt=undefined;
  }
  await result.save({session});
  return result._id;
}
