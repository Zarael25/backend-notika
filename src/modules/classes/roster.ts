import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { delegated } from '../access/access.service';
import { requireCourseYear } from '../courses/course.rules';
import { defaultSubjectColor } from '../subjects/schemas/subject.schema';
import type { RosterPath, RosterStudent, RosterView } from './class.dto';

import { compareStudents } from '../users/student-order';

type RosterEntry = Omit<RosterStudent,'listNumber'> & {hasSingleSurname:boolean};

export async function readRoster(m:DatabaseService['models'],session:ClientSession,path:RosterPath,
  actor:{id:Types.ObjectId|string;assistant:boolean},seatIds?:Map<string,string>,singleCodes?:Set<string>):Promise<RosterView> {
  const institutionId=path.id, academicYear=Number(path.year);
  const classId=path.classId.toLowerCase(), courseId=path.courseId.toLowerCase();
  const scope={institutionId,academicYear};
  const current=await requireCourseYear(m,session,institutionId,academicYear);
  const filter:Record<string,unknown>={...scope,_id:classId,courseIds:courseId};
  if (actor.assistant) {
    const member=await m.memberships.findOne({institutionId,userId:actor.id,active:true,roles:'assistant'}).session(session);
    if (!member || current!==academicYear) throw new NotFoundException();
    filter.grants={$elemMatch:{membershipId:member._id,permissions:{$in:[...delegated]}}};
  }
  const active=actor.assistant?{active:true}:{};
  const group=await m.classes.findOne(filter).session(session);
  const course=await m.courses.findOne({...scope,_id:courseId,...active}).select('active').session(session);
  if (!group || !course)
    throw new NotFoundException();

  // Only the owner needs other alternatives. Use the block saved on the class.
  const block=group.specialtyBlockCode;
  const groups=block && !actor.assistant ? await m.classes.find({...scope,courseIds:courseId,
    specialtyBlockCode:block}).session(session) : [group];
  const subjects=await m.subjects.find({institutionId,...active,_id:{$in:groups.map(g=>g.subjectId)}})
    .select('name color active').session(session);
  const catalog=new Map(subjects.map(s=>[String(s._id),s]));
  if (!catalog.has(String(group.subjectId))) throw new NotFoundException();
  const editable=!actor.assistant && course.active && catalog.get(String(group.subjectId))?.active;
  const alternatives=new Map(groups.map(g=>[String(g._id),catalog.get(String(g.subjectId))]));
  const now=new Date();
  const seats=await m.classEnrollments.find({...scope,status:'active',
    startsAt:{$lte:now},$or:[{endsAt:null},{endsAt:{$gt:now}}],classId:{$in:groups.map(g=>g._id)}})
    .select('enrollmentId studentMembershipId classId specialtyBlockCode').session(session);
  const byEnrollment=new Map<string,typeof seats[number]>();
  for (const seat of seats) {
    if (seat.specialtyBlockCode!==block) continue;
    const key=String(seat.enrollmentId);
    if (byEnrollment.has(key)) throw new ConflictException();
    byEnrollment.set(key,seat);
  }
  const enrollments=await m.enrollments.find({courseId,status:'active'}).session(session);
  const members=await m.memberships.find({institutionId,roles:'student',active:true,
    _id:{$in:enrollments.map(e=>e.studentMembershipId)}}).select('userId enrollmentRevision').session(session);
  const users=await m.users.find({_id:{$in:members.map(member=>member.userId)},studentCode:{$exists:true}})
    .select('profile.displayName profile.hasSingleSurname studentCode').session(session);
  const profiles=new Map(users.map(user=>[String(user._id),user]));
  const revisions=new Map(members.map(member=>[String(member._id),member.enrollmentRevision ?? 0]));
  const students=new Map(members.map(member=>[String(member._id),profiles.get(String(member.userId))]));
  const ordered:RosterEntry[]=[];
  for (const enrollment of enrollments) {
    const user=students.get(String(enrollment.studentMembershipId));
    if (!user?.studentCode || !user.profile?.displayName) continue;
    const seat=byEnrollment.get(String(enrollment._id));
    const match=seat && String(seat.studentMembershipId)===String(enrollment.studentMembershipId)
      ? String(seat.classId) : undefined;
    const subject=match?alternatives.get(match):undefined;
    if (seat && match===classId) seatIds?.set(user.studentCode,String(seat._id));
    if(!actor.assistant && user.profile.hasSingleSurname)singleCodes?.add(user.studentCode);
    ordered.push({
      ...(editable ? {enrollmentId:String(enrollment._id),revision:revisions.get(String(enrollment.studentMembershipId))} : {}),
      hasSingleSurname:user.profile.hasSingleSurname===true,
      displayName:user.profile.displayName,studentCode:user.studentCode,
      status:match===classId?'enrolled':match?'alternative':'unassigned',
      ...(subject?{subjectName:subject.name,color:subject.color ?? defaultSubjectColor}:{})});
  }
  ordered.sort(compareStudents);
  // Keep course numbers stable across class views, including delegated access.
  const visible:RosterStudent[]=[];
  ordered.forEach(({hasSingleSurname,...row},index)=>{
    if (!actor.assistant || row.status==='enrolled') visible.push({...row,listNumber:index+1});
  });
  return {...scope,classId,courseId,enrolledOnly:actor.assistant,students:visible};
}
