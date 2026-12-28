import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { delegated } from '../access/access.service';
import { record } from '../audit/record';
import { requireCourseYear, requireUnlinkedCourse } from './course.rules';
import { CourseInput, CoursesPath, CourseStatus, CourseView } from './course.dto';

type Target = CoursesPath & {courseId?:string};
type Course = Omit<CourseView,'id'|'institutionId'|'enrollmentCount'> & {_id:Types.ObjectId,institutionId:Types.ObjectId};

function snapshot({level,grade,section,shift,active}:Course) {
  return {level,grade,section,shift,active};
}

function view(row:Course,enrollmentCount:number):CourseView {
  return {id:String(row._id),institutionId:String(row.institutionId),academicYear:row.academicYear,
    ...snapshot(row),enrollmentCount};
}

@Injectable()
export class CoursesService {
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService) {}

  private async actor(header:string,target:Target,action:string) {
    const {user,scope}=await this.auth.authenticate(header);
    const owner=scope.systemRole==='owner';
    const read=action==='course.list' || action==='course.read';
    const denied=()=>this.db.transaction(session=>record(this.db,{
      actorUserId:user._id,actorRole:scope.systemRole ?? 'student',action,status:'denied',
      institutionId:target.id,academicYear:Number(target.year),
      target:target.courseId ? {collection:'courses',documentId:target.courseId}
        : {collection:'institutions',documentId:target.id},
    },session));
    if (user.session.channel!=='web' || (!owner && (!read || scope.systemRole!=='assistant'))) {
      await denied();
      throw new ForbiddenException();
    }
    return {id:user._id,owner,denied};
  }

  private async allowedIds(session:ClientSession,institutionId:string,academicYear:number,userId:unknown) {
    const m=this.db.models;
    const member=await m.memberships.findOne({institutionId,userId,active:true,roles:'assistant'}).session(session);
    if (!member) throw new NotFoundException();
    const classes=await m.classes.find({institutionId,academicYear,grants:{$elemMatch:{
      membershipId:member._id,permissions:{$in:[...delegated]},
    }}}).select('courseIds subjectId').lean().session(session);
    if (!classes.length) throw new NotFoundException();
    const subjects=await m.subjects.distinct('_id',{institutionId,active:true,
      _id:{$in:classes.map(item=>item.subjectId)}}).session(session);
    const active=new Set(subjects.map(String));
    return classes.filter(item=>active.has(String(item.subjectId))).flatMap(item=>item.courseIds);
  }

  async read(header:string,target:Target) {
    const actor=await this.actor(header,target,target.courseId?'course.read':'course.list');
    const {id:institutionId,courseId}=target;
    const academicYear=Number(target.year);
    const m=this.db.models;
    return this.db.transaction(async session=>{
      const ids=actor.owner?null:await this.allowedIds(session,institutionId,academicYear,actor.id);
      const current=await requireCourseYear(m,session,institutionId,academicYear);
      if (!actor.owner && current!==academicYear) throw new NotFoundException();
      const rows=await m.courses.find({institutionId,academicYear,
        ...(ids?{active:true,_id:{$in:ids}}:{}),
        ...(courseId?{$and:[{_id:courseId}]}:{}),
      }).sort({level:1,grade:1,section:1,shift:1}).session(session);
      if (courseId && !rows.length) throw new NotFoundException();
      if (!rows.length) return [];
      const counts=await m.enrollments.aggregate<{_id:Types.ObjectId,count:number}>([
        {$match:{courseId:{$in:rows.map(row=>row._id)},status:'active'}},
        {$group:{_id:'$courseId',count:{$sum:1}}},
      ]).session(session);
      const totals=new Map(counts.map(item=>[String(item._id),item.count]));
      return rows.map(row=>view(row,totals.get(String(row._id))??0));
    }).catch(async error=>{
      // Preserve the same 404 for missing and out-of-scope courses.
      if (!actor.owner && error instanceof NotFoundException) await actor.denied();
      throw error;
    });
  }

  private indexes?:Promise<unknown>;
  async save(header:string,target:Target,input:CourseInput|CourseStatus) {
    const action='active' in input ? (input.active?'course.reactivate':'course.deactivate')
      : (target.courseId?'course.update':'course.create');
    const actor=await this.actor(header,target,action);
    const {id:institutionId,courseId}=target;
    const academicYear=Number(target.year);
    const m=this.db.models;
    if ('level' in input && input.level==='initial' && input.grade>2) throw new BadRequestException();
    this.indexes??=m.courses.createIndexes().catch(error=>{this.indexes=undefined;throw error;});
    await this.indexes;
    try {
      return await this.db.transaction(async session=>{
        await requireCourseYear(m,session,institutionId,academicYear);
        const row=courseId?await m.courses.findOne({_id:courseId,institutionId,academicYear}).session(session)
          :new m.courses({institutionId,academicYear});
        if (!row) throw new NotFoundException();
        const courseBefore=row.isNew?undefined:snapshot(row);
        if ('active' in input) {
          row.active=input.active;
        } else {
          const {level,grade,section,shift}=input;
          row.set({level,grade,section,shift});
          if (courseId && row.isModified()) await requireUnlinkedCourse(m,session,courseId);
        }
        if (row.isNew || row.isModified()) {
          await row.save({session});
          await record(this.db,{actorUserId:actor.id,actorRole:'owner',institutionId,
            academicYear, courseBefore, courseAfter:snapshot(row),
            action,status:'success',target:{collection:'courses',documentId:row._id}},session);
        }
        const count=await m.enrollments.countDocuments({courseId:row._id,status:'active'}).session(session);
        return view(row,count);
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      if ((error as Error).name==='ValidationError') throw new BadRequestException();
      throw error;
    }
  }
}
