import { readRoster } from './roster';
import { register } from './registration';
import type { GroupRegistration, RegistrationInput, RosterPath } from './class.dto';
import { defaultSubjectColor } from '../subjects/schemas/subject.schema';
import { delegated } from '../access/access.service';
import { NotFoundException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { record, type Event } from '../audit/record';
import { AuthService } from '../auth/auth.service';
import { requireCourseYear } from '../courses/course.rules';
import { classAssignment } from './class.rules';
import type { ClassInput, ClassView } from './class.dto';

@Injectable()
export class ClassesService {
  constructor(private readonly db: DatabaseService,private readonly auth: AuthService) {}

  private async actor(header:string,institutionId:string,academicYear:number,action:string,
    target:Event['target']={collection:'institutions',documentId:institutionId},classId?:string) {
    const {user,scope}=await this.auth.authenticate(header);
    const event={institutionId,academicYear,action,target,classId,actorUserId:user._id,
      actorRole:scope.systemRole ?? 'student'};
    if (user.session.channel!=='web' || (scope.systemRole!=='owner' && !(['class.bySubject','class.byCourse','class.roster'].includes(action) && scope.systemRole==='assistant'))) {
      await record(this.db,{...event,status:'denied'});
      throw new ForbiddenException();
    }
    const denied=async(error:unknown):Promise<never>=>{
      if (scope.systemRole==='assistant' && error instanceof NotFoundException)
        await this.db.transaction(session=>record(this.db,{...event,status:'denied'},session));
      throw error;
    };
    return {id:user._id, assistant:scope.systemRole==='assistant',event,denied};
  }

  async registration(header:string,path:RosterPath,input:RegistrationInput | GroupRegistration) {
    const action='students' in input ? 'enroll' : input.action;
    const students='students' in input ? input.students : [input];
    const actor=await this.actor(header,path.id,Number(path.year),'class.'+action,
      {collection:'courses',documentId:path.courseId},path.classId);
    try {
      return await this.db.transaction(async session=>{
        // Commit the entire selection and its audit entries together.
        for (const {enrollmentId,revision} of students) {
          const documentId=await register(this.db.models,session,path,{enrollmentId,revision,action,confirmed:input.confirmed});
          await record(this.db,{...actor.event,status:'success',target:{collection:'classEnrollments',documentId}},session);
        }
        return readRoster(this.db.models,session,path,actor);
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }

  async roster(header:string,path:RosterPath) {
    const actor=await this.actor(header,path.id,Number(path.year),'class.roster',
      {collection:'courses',documentId:path.courseId},path.classId);
    return this.db.transaction(async session=>{
      const roster=await readRoster(this.db.models,session,path,actor);
      await record(this.db,{...actor.event,status:'success'},session);
      return roster;
    }).catch(actor.denied);
  }

  async list(header:string,institutionId:string,academicYear:number,
    criteria?: {subjectId:string} | {teacherId:string} | {courseId:string}):Promise<ClassView[]> {
    const subjectId=criteria && 'subjectId' in criteria ? criteria.subjectId : undefined;
    const teacherId=criteria && 'teacherId' in criteria ? criteria.teacherId : undefined;
    const courseId=criteria && 'courseId' in criteria ? criteria.courseId : undefined;
    const action=courseId?'class.byCourse':teacherId?'class.byTeacher':subjectId?'class.bySubject':'class.list';
    const target=courseId?{collection:'courses',documentId:courseId}:
      subjectId?{collection:'subjects',documentId:subjectId}:
      teacherId?{collection:'teachers',documentId:teacherId}:undefined;
    const actor=await this.actor(header,institutionId,academicYear,action,target);
    const m=this.db.models;
    const scope={institutionId,academicYear};
    return this.db.transaction(async session=>{
      const current=await requireCourseYear(m,session,institutionId,academicYear);
      const filter:Record<string,unknown>={...scope};
      if (courseId) {
        if (!await m.courses.exists({...scope,_id:courseId,...(actor.assistant?{active:true}:{})}).session(session))
          throw new NotFoundException();
        filter.courseIds=courseId;
      }
      if (teacherId) {
        if (!await m.teachers.exists({_id:teacherId,institutionId}).session(session)) throw new NotFoundException();
        filter.teacherId=teacherId;
      }
      if (subjectId) {
        filter.subjectId=subjectId;
        if (!await m.subjects.exists({_id:subjectId,institutionId,...(actor.assistant?{active:true}:{})})
          .session(session)) throw new NotFoundException();
      }
      if (actor.assistant) {
        const member=await m.memberships.findOne({institutionId,userId:actor.id,active:true,roles:'assistant'}).session(session);
        if (!member || current!==academicYear) throw new NotFoundException();
        filter.grants={$elemMatch:{membershipId:member._id,permissions:{$in:[...delegated]}}};
      }
      const periods=await m.periods.find(scope).sort({ordinal:1}).session(session);
      const rows=await m.classes.find(filter).sort({_id:1}).session(session);
      const active=actor.assistant?new Set((await m.courses.distinct('_id',{...scope,active:true,
        _id:{$in:rows.flatMap(row=>row.courseIds)}}).session(session)).map(String)):null;
      const subjects=courseId?await m.subjects.find({institutionId,_id:{$in:rows.map(row=>row.subjectId)},
        ...(actor.assistant?{active:true}:{})}).select('name color active').session(session):[];
      const catalog=new Map(subjects.map(s=>[String(s._id),{
        subjectName:s.name,subjectColor:s.color ?? defaultSubjectColor,subjectActive:s.active,
      }]));
      const visible=rows.filter(row=>!courseId || catalog.has(String(row.subjectId))).map(row=>({row,courseIds:row.courseIds.map(String)
        .filter((id:string)=>!active || active.has(id))})).filter(item=>item.courseIds.length);
      if (actor.assistant && !visible.length) throw new NotFoundException();
      const teachers=subjectId || courseId?await m.teachers.find({institutionId,
        _id:{$in:visible.map(({row})=>row.teacherId).filter(Boolean)}}).select('displayName').session(session):[];
      const names=new Map(teachers.map(t=>[String(t._id),t.displayName]));
      return visible.map(({row,courseIds})=>({...scope,id:String(row._id),subjectId:String(row.subjectId),
        ...(courseId?catalog.get(String(row.subjectId)):{}),
        ...(subjectId || courseId?{teacherName:names.get(String(row.teacherId)) ?? null}:{}),
        teacherId:row.teacherId?String(row.teacherId):null,courseIds,
        terms:periods.map(period=>{
          const term=row.gradingTerms.find((t:{periodId:Types.ObjectId})=>String(t.periodId)===String(period._id));
          const max=(code:string)=>{
            const category=term?.categories.find((c:{code:string})=>c.code===code);
            if (!category) throw new ConflictException();
            return category.maxPoints;
          };
          return {practice:max('practice'),exam:max('exam')};
        })}));
    }).catch(actor.denied);
  }

  async create(header:string,institutionId:string,academicYear:number,input:ClassInput):Promise<ClassView> {
    const action='class.create';
    const {id:actorUserId}=await this.actor(header,institutionId,academicYear,action);
    const m=this.db.models;
    const scope={institutionId,academicYear};
    const {subjectId,teacherId,courseIds,terms}=input;
    return this.db.transaction(async session=>{
      const assignment=await classAssignment(m,session,{...scope,subjectId,teacherId,courseIds});
      // Coordinate with changes to the subject's exclusive block.
      await m.subjects.updateOne({_id:subjectId,institutionId},{$inc:{assignmentRevision:1}},{session});
      // Serialize overlapping assignments and changes to referenced courses.
      await m.courses.updateMany({...scope,_id:{$in:courseIds}},{$inc:{assignmentRevision:1}},{session});
      if (await m.classes.exists({...scope,subjectId,courseIds:{$in:courseIds}}).session(session))
        throw new ConflictException();
      const periods=await m.periods.find(scope).sort({ordinal:1}).session(session);
      if (periods.length!==3) throw new ConflictException();
      const gradingTerms=periods.map((period,index)=>({periodId:period._id,
        categories:(['practice','exam'] as const).map(code=>({
          categoryId:new Types.ObjectId(),code,name:code==='practice'?'Prácticos':'Exámenes',
          maxPoints:terms[index][code],active:true,averageVisible:false,
        }))}));
      const row=new m.classes({...assignment,gradingTerms,grants:[],revision:1});
      await row.save({session});
      await record(this.db,{...scope,actorUserId,actorRole:'owner',action,status:'success',
        academicAfter:{revision:1,teacherId,subjectId,courseIds,terms},
        classId:row._id,target:{collection:'classes',documentId:row._id}},session);
      return {...scope,id:String(row._id),subjectId,teacherId,courseIds,terms};
    });
  }
}
