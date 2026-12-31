import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';
import type { RegistrationInput, GroupRegistration, RosterPath } from './class.dto';
import { classSeats } from './class.rules';

export async function register(m:DatabaseService['models'],session:ClientSession,path:RosterPath,input:RegistrationInput | GroupRegistration) {
  const {id:institutionId,classId,courseId}=path;
  const academicYear=Number(path.year);
  const action='students' in input ? 'enroll' : input.action;
  const students='students' in input ? input.students : [input];
  const revisions=new Map(students.map(row=>[row.enrollmentId.toLowerCase(),row.revision]));
  if (input.confirmed!==true || !students.length || revisions.size!==students.length) throw new ConflictException();
  await requireCourseYear(m,session,institutionId,academicYear);
  const {fields,members,code}=await classSeats(m,session,institutionId,academicYear,classId,courseId,[...revisions.keys()]);
  const versions=new Map(members.map(member=>[String(member._id),member.enrollmentRevision ?? 0]));
  const seats=await m.classEnrollments.find({classId,enrollmentId:{$in:[...revisions.keys()]}}).session(session);
  const existing=new Map(seats.map(seat=>[String(seat.enrollmentId),seat]));
  const now=new Date();
  const updates=fields.map(field=>{
    const key=String(field.enrollmentId);
    const seat=existing.get(key);
    if (versions.get(String(field.studentMembershipId))!==revisions.get(key)) throw new ConflictException();
    if (seat && (String(seat.institutionId)!==institutionId.toLowerCase() || seat.academicYear!==academicYear ||
        !seat.studentMembershipId.equals(field.studentMembershipId) || seat.specialtyBlockCode!==code))
      throw new ConflictException();
    const active=seat?.status==='active' && (!seat.endsAt || seat.endsAt>now);
    if ((seat && seat.startsAt>now) || (action==='withdraw' ? !active : active)) throw new ConflictException();
    const result=seat ?? new m.classEnrollments(field);
    if (action==='withdraw') {
      result.status='withdrawn';
      result.endsAt=now;
    } else {
      result.status='active';
      result.startsAt=now;
      result.endsAt=undefined;
    }
    return result;
  });
  const memberIds=members.map(member=>member._id);
  if (action==='enroll' && code) {
    const block={institutionId,academicYear,studentMembershipId:{$in:memberIds},specialtyBlockCode:code,status:'active'};
    if (await m.classEnrollments.exists({...block,$or:[{endsAt:null},{endsAt:{$gt:now}}]}).session(session))
      throw new ConflictException();
    await m.classEnrollments.updateMany({...block,endsAt:{$lte:now}},{$set:{status:'inactive'}},{session});
  }
  // Serialize against annual transfers and concurrent changes from another class.
  await m.memberships.updateMany({_id:{$in:memberIds}},{$inc:{enrollmentRevision:1}},{session});
  await m.classEnrollments.bulkSave(updates,{session});
  return updates.map(seat=>seat._id);
}
