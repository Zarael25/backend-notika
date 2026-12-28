import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { record } from '../audit/record';
import { AuthService } from '../auth/auth.service';
import type { CoursesPath } from '../courses/course.dto';
import { requireCourseYear } from '../courses/course.rules';
import { createStudent } from '../students/students.service';
import { previewRows, type ConfirmInput, type ConfirmResult, type PreviewInput } from './preview';
import { compareStudents } from '../users/student-order';
import type { AnnualDirectory, AnnualStudent, CreateEnrollment, TransferEnrollment } from './enrollment.dto';

type Scope = {institutionId:string; academicYear:number};
type Change = CreateEnrollment | TransferEnrollment;
type Models = DatabaseService['models'];

async function assign(m:Models,session:ClientSession,scope:Scope,input:Change) {
  const {institutionId}=scope;
  const member=await m.memberships.findOne({institutionId,userId:input.studentId,active:true,roles:['student']}).session(session);
  if (!member || !await m.users.exists({_id:input.studentId,studentCode:{$exists:true},
    systemRole:{$exists:false},username:{$exists:false}}).session(session)) throw new NotFoundException();

  const revision=member.enrollmentRevision ?? 0;
  const courseIds=await m.courses.distinct('_id',scope).session(session);
  if (!courseIds.some(id=>String(id)===input.courseId.toLowerCase())) throw new NotFoundException();
  const studentMembershipId=member._id;
  const rows=await m.enrollments.find({studentMembershipId,courseId:{$in:courseIds}}).session(session);
  const active=rows.filter(row=>row.status==='active');
  const destination=rows.find(row=>row.courseId.equals(input.courseId));
  if (destination && destination.status!=='transferred') throw new ConflictException();
  if ('fromEnrollmentId' in input) {
    if (input.confirmed!==true || revision!==input.revision || active.length!==1 ||
        !active[0]._id.equals(input.fromEnrollmentId)) throw new ConflictException();
  } else if (active.length || destination) throw new ConflictException();
  // Serialize changes even when simultaneous requests choose different courses.
  const course=await m.courses.updateOne({...scope,_id:input.courseId,active:true},
    {$inc:{assignmentRevision:1}},{session});
  if (!course.matchedCount) throw new NotFoundException();
  await m.memberships.updateOne({_id:member._id},{$inc:{enrollmentRevision:1}},{session});
  const next=destination ?? new m.enrollments({studentMembershipId,courseId:input.courseId});
  if ('fromEnrollmentId' in input) {
    const previous=active[0];
    const at=new Date();
    previous.status='transferred';
    await previous.save({session});
    await m.classEnrollments.updateMany({...scope,studentMembershipId,enrollmentId:previous._id,status:'active'},
      {$set:{status:'transferred',endsAt:at}},{session});
    next.transfers=[...(next.transfers ?? []),{fromCourseId:previous.courseId,at,revision:revision+1}];
  }
  next.status='active';
  await next.save({session});
  return next._id;
}

async function readDirectory(m:Models,session:ClientSession,scope:Scope):Promise<AnnualDirectory> {
  const members=await m.memberships.find({institutionId:scope.institutionId,active:true,roles:['student']})
    .select('userId enrollmentRevision').session(session);
  const users=await m.users.find({_id:{$in:members.map(row=>row.userId)},studentCode:{$exists:true},
    systemRole:{$exists:false},username:{$exists:false}})
    .select('profile.displayName profile.hasSingleSurname studentCode active').session(session);
  const courses=await m.courses.distinct('_id',scope).session(session);
  const rows=await m.enrollments.find({courseId:{$in:courses},studentMembershipId:{$in:members.map(x=>x._id)}})
    .select('studentMembershipId courseId status transfers').session(session);
  const entries=new Map<string,AnnualStudent & {hasSingleSurname:boolean}>();
  const profiles=new Map(users.map(user=>[String(user._id),user]));
  for (const member of members) {
    const user=profiles.get(String(member.userId));
    if (!user) continue;
    entries.set(String(member._id),{studentId:String(user._id),studentCode:user.studentCode,
      displayName:user.profile.displayName,hasSingleSurname:user.profile.hasSingleSurname===true,
      active:user.active,revision:member.enrollmentRevision ?? 0,transfers:[]});
  }
  for (const row of rows) {
    const entry=entries.get(String(row.studentMembershipId));
    if (!entry) continue;
    for (const transfer of row.transfers ?? []) entry.transfers.push({
      fromCourseId:String(transfer.fromCourseId),toCourseId:String(row.courseId),at:transfer.at.toISOString()});
    if (row.status!=='active') continue;
    if (entry.enrollmentId) throw new ConflictException();
    entry.enrollmentId=String(row._id);
    entry.courseId=String(row.courseId);
  }
  const counts=new Map<string,number>();
  const students=[...entries.values()].sort(compareStudents).map(({hasSingleSurname,...entry})=>{
    entry.transfers.sort((a,b)=>a.at.localeCompare(b.at));
    if (entry.courseId) {
      entry.listNumber=(counts.get(entry.courseId) ?? 0)+1;
      counts.set(entry.courseId,entry.listNumber);
    }
    return entry;
  });
  return {...scope,students};
}

@Injectable()
export class EnrollmentsService {
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService) {}

  private async importActor(header:string,path:CoursesPath,courseId:string,action:'import.preview'|'import.confirm') {
    const {user,scope}=await this.auth.authenticate(header);
    const event={institutionId:path.id,academicYear:Number(path.year),actorUserId:user._id,
      actorRole:scope.systemRole ?? 'student',action,target:{collection:'courses',documentId:courseId}};
    if (user.session.channel!=='web' || scope.systemRole!=='owner') {
      await record(this.db,{...event,status:'denied'});
      throw new ForbiddenException();
    }
    return event;
  }

  async preview(header:string,path:CoursesPath,input:PreviewInput) {
    await this.importActor(header,path,input.courseId,'import.preview');
    const academicYear=Number(path.year);
    return this.db.transaction(async session=>{
      await requireCourseYear(this.db.models,session,path.id,academicYear);
      return previewRows(this.db.models,session,{institutionId:path.id,academicYear},input);
    });
  }

  async confirm(header:string,path:CoursesPath,input:ConfirmInput):Promise<ConfirmResult> {
    const audit=await this.importActor(header,path,input.courseId,'import.confirm');
    const school={institutionId:path.id,academicYear:Number(path.year)};
    const m=this.db.models;
    const {courseId,row,action}=input;
    const event={...school,actorUserId:audit.actorUserId,actorRole:audit.actorRole,status:'success' as const};
    try {
      return await this.db.transaction(async session=>{
        await requireCourseYear(m,session,path.id,school.academicYear);
        const [current]=(await previewRows(m,session,school,{courseId,rows:[input]})).results;
        if (input.confirmed!==true || current.status!==action || current.studentCode!==input.studentCode ||
            current.revision!==input.revision || current.fromCourseId!==input.fromCourseId ||
            (action==='transfer' && input.confirmTransfer!==true)) throw new ConflictException();

        const student=action==='new' ? await createStudent(m,session,path.id,input) :
          await m.users.findOne({studentCode:current.studentCode,identityNumber:input.identityNumber.trim()})
            .select('studentCode').session(session);
        if (!student) throw new ConflictException();
        const studentId=String(student._id);
        if (action==='new') await record(this.db,{...event,action:'student.create',
          target:{collection:'users',documentId:student._id}},session);
        let change:Change={courseId,studentId};
        if (action==='transfer') {
          const member=await m.memberships.findOne({institutionId:path.id,userId:studentId,active:true,roles:['student']}).session(session);
          const origin=member && await m.enrollments.findOne({studentMembershipId:member._id,
            courseId:current.fromCourseId,status:'active'}).session(session);
          if (!origin || current.revision===undefined) throw new ConflictException();
          change={...change,confirmed:true,revision:current.revision,fromEnrollmentId:String(origin._id)};
        }
        const enrollment=await assign(m,session,school,change);
        await record(this.db,{...event,action:action==='transfer'?'enrollment.transfer':'enrollment.create',
          target:{collection:'enrollments',documentId:enrollment}},session);
        await record(this.db,{...audit,status:'success',target:{collection:'enrollments',documentId:enrollment}},session);
        return {courseId,row,action,studentCode:student.studentCode};
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }

  async directory(header:string,path:CoursesPath,input?:Change) {
    const {user,scope}=await this.auth.authenticate(header);
    const school={institutionId:path.id,academicYear:Number(path.year)};
    const action=!input?'enrollment.list':'fromEnrollmentId' in input?'enrollment.transfer':'enrollment.create';
    const event={...school,actorUserId:user._id,actorRole:scope.systemRole ?? 'student',action};
    const target={collection:'institutions',documentId:path.id};
    if (user.session.channel!=='web' || scope.systemRole!=='owner') {
      await record(this.db,{...event,status:'denied',target});
      throw new ForbiddenException();
    }
    const m=this.db.models;
    try {
      return await this.db.transaction(async session=>{
        await requireCourseYear(m,session,path.id,school.academicYear);
        const id=input && await assign(m,session,school,input);
        const directory=await readDirectory(m,session,school);
        await record(this.db,{...event,status:'success',target:id?{collection:'enrollments',documentId:id}:target},session);
        return directory;
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }
}
