import {noticeHistory,retryDeliveries} from '../notifications/history';
import {deliverPush,availableAndroid} from '../notifications/push';
import {previewDispatch,confirmDispatch} from '../notifications/dispatch';
import type {NoticeInput,ConfirmNotice} from './class.dto';
import {resolveRecipients} from '../notifications/recipients';
import type {NoticeQuery,NoticeHistoryQuery,NoticeRetry} from './class.dto';
import {dailySummary,attachTrace} from '../reviews/daily';
import {approvedRows,reserveGrades,finishGrades,checkApprovals} from '../sheets/send';
import {publishVerified} from '../sheets/verify';
import type {VerifyRequest,SyncRequest} from './class.dto';
import {saveDecisions} from '../reviews/decisions';
import type {ReviewRequest} from './class.dto';
import {syncPreview} from '../sheets/preview';
import {headerScope,planHeaders,verifyHeaders} from '../sheets/headers';
import { codeScope, codePlan, verifyCodes } from '../sheets/codes';
import type {CodeRequest} from './class.dto';
import { batchDestinations } from '../sheets/batch';
import { spreadsheetId } from '../sheets/connection';
import { destinations } from '../sheets/destinations';
import type { SheetRequest } from './class.dto';
import { saveDrafts } from './drafts';
import { changeExclusions } from './exclusions';
import type { DraftInput, ExclusionInput } from './class.dto';
import { manageActivity } from './manage-activity';
import type { ActivityInput } from './class.dto';
import { readGradebook } from './gradebook';
import type { GradebookPath } from './class.dto';
import { previousBatch, saveImport } from './import-grades';
import { classParticipants, compareSubmissions, previewGrades } from './submissions';
import type { ImportInput, SubmissionQuery } from './class.dto';
import { classWork } from './work';
import type { WorkInput } from './class.dto';
import { annualSettings, applyLimits } from './annual-limits';
import type { AnnualLimitsInput } from './class.dto';
import { compareRoster, checkPairs, type LocalStudent } from '../classroom/students';
import type { MatchInput } from './class.dto';
import { ClassroomService } from '../classroom/classroom';
import type { ClassroomPath, LinkInput } from './class.dto';
import type { ClientSession } from 'mongoose';
import { readRoster } from './roster';
import { register } from './registration';
import type { GroupRegistration, RegistrationInput, RosterPath } from './class.dto';
import { defaultSubjectColor } from '../subjects/schemas/subject.schema';
import { delegated } from '../access/access.service';
import { NotFoundException, ConflictException, ForbiddenException, UnauthorizedException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { record, type Event } from '../audit/record';
import { AuthService } from '../auth/auth.service';
import { requireCourseYear } from '../courses/course.rules';
import { classAssignment } from './class.rules';
import type { ClassInput, ClassView } from './class.dto';

@Injectable()
export class ClassesService {
  constructor(private readonly db: DatabaseService,private readonly auth: AuthService, private readonly google:ClassroomService) {}

  private async actor(header:string,institutionId:string,academicYear:number,action:string,
    target:Event['target']={collection:'institutions',documentId:institutionId},classId?:string,ordinal?:number) {
    const {user,scope}=await this.auth.authenticate(header);
    const event={institutionId,academicYear,action,target,classId,...(ordinal?{ordinal}:{}),actorUserId:user._id,
      actorRole:scope.systemRole ?? 'student'};
    if (user.session.channel!=='web' || (scope.systemRole!=='owner' && !(['class.bySubject','class.byCourse','class.roster','class.gradebook','grade.comparison','grade.drafts','limits.read'].includes(action) && scope.systemRole==='assistant'))) {
      await record(this.db,{...event,status:'denied'});
      throw new ForbiddenException();
    }
    const denied=async(error:unknown):Promise<never>=>{
      if (scope.systemRole==='assistant' && error instanceof NotFoundException)
        await this.db.transaction(session=>record(this.db,{...event,status:'denied'},session));
      throw error;
    };
    return {id:String(user._id), assistant:scope.systemRole==='assistant',event,denied};
  }

  // The local installation runs one API process. Serialize conflicting links across classes.
  private linking = new Set<string>();

  private async recheckOwner(header:string,id:Types.ObjectId|string) {
    const {user,scope}=await this.auth.authenticate(header);
    if(user.session.channel!=='web' || scope.systemRole!=='owner' || String(user._id)!==String(id))
      throw new ForbiddenException();
  }

  private async auditClassroom<T>(event:Omit<Event,'status'>,operation:()=>Promise<T>) {
    try {
      return await operation();
    } catch(error) {
      const status=error instanceof UnauthorizedException || error instanceof ForbiddenException || error instanceof NotFoundException?'denied':'failed';
      await record(this.db,{...event,status});
      throw error;
    }
  }

  async work(header:string,path:ClassroomPath,input?:WorkInput) {
    const academicYear=Number(path.year);
    const action=input?'class.registerWork':'class.readWork';
    const actor=await this.actor(header,path.id,academicYear,action,{collection:'classes',documentId:path.classId},path.classId,input?.ordinal);
    return this.auditClassroom(actor.event,async()=>{
      const group=await this.db.models.classes.findOne({_id:path.classId,institutionId:path.id,academicYear}).select('classroomCourseId');
      if (!group) throw new NotFoundException();
      if (!group.classroomCourseId) {
        if (input) throw new ConflictException();
        await record(this.db,{...actor.event,status:'success'});
        return {unlinked:true};
      }
      const source=await this.google.work(header,group.classroomCourseId);
      await this.recheckOwner(header,actor.id);
      return this.db.transaction(async session=>{
        const result=await classWork(this.db.models,session,path,group.classroomCourseId,source,input);
        await record(this.db,{...actor.event,status:'success'},session);
        return result;
      });
    });
  }

  async importHistory(header:string,path:ClassroomPath) {
    const m=this.db.models;
    const {classId}=path;
    const academicYear=Number(path.year);
    const actor=await this.actor(header,path.id,academicYear,'class.importHistory',{collection:'classes',documentId:classId},classId);
    return this.auditClassroom(actor.event,async()=>{
      if(!await m.classes.exists({_id:classId,institutionId:path.id,academicYear})) throw new NotFoundException();
      const history=await m.importBatches.find({classId,status:'completed',summary:{$exists:true}})
        .sort({startedAt:-1}).limit(30).select('startedAt summary -_id').lean();
      await record(this.db,{...actor.event,status:'success'});
      return history;
    });
  }

  async importGrades(header:string,path:ClassroomPath,input:ImportInput) {
    const {classId}=path;
    const academicYear=Number(path.year);
    const actor=await this.actor(header,path.id,academicYear,'class.importGrades',{collection:'classes',documentId:classId},classId,input.ordinal);
    return this.auditClassroom(actor.event,async()=>{
      const m=this.db.models;
      const group=await m.classes.findOne({_id:classId,institutionId:path.id,academicYear}).select('classroomCourseId');
      if(!group) throw new NotFoundException();
      const prior=await previousBatch(m,classId,input);
      if(prior) {
        await record(this.db,{...actor.event,action:'class.replayImport',status:'success'});
        return prior;
      }
      const course=group.classroomCourseId;
      if(!course) throw new ConflictException();
      const source=await this.google.work(header,course);
      const view=await this.db.transaction(session=>classWork(m,session,path,course,source));
      if(!('rows' in view) || view.version!==input.version ||
        input.items.some(i=>!view.rows.some(w=>w.id===i.id && !w.issue && w.ordinal===input.ordinal)))
        throw new ConflictException();
      const queue=[...input.items];
      const deliveries=new Map<string,Awaited<ReturnType<ClassroomService['submissions']>>>();
      const read=async()=>{
        while(queue.length){
          const {id}=queue.shift()!;
          deliveries.set(id,await this.google.submissions(header,course,id));
        }
      };
      await Promise.all([read(),read()]);
      await this.recheckOwner(header,actor.id);
      return this.db.transaction(async session=>{
        const result=await saveImport(m,session,path,actor,course,source,deliveries,input);
        await record(this.db,{...actor.event,action:result.replayed?'class.replayImport':actor.event.action,status:'success'},session);
        return result;
      });
    });
  }

  async submissions(header:string,path:ClassroomPath,input:SubmissionQuery) {
    const academicYear=Number(path.year);
    const actor=await this.actor(header,path.id,academicYear,'class.readSubmissions',
      {collection:'classes',documentId:path.classId},path.classId,input.ordinal);
    return this.auditClassroom(actor.event,async()=>{
      const m=this.db.models;
      const group=await m.classes.findOne({_id:path.classId,institutionId:path.id,academicYear}).select('classroomCourseId');
      if (!group?.classroomCourseId) throw new NotFoundException();
      const course=group.classroomCourseId;
      const source=await this.google.work(header,course);
      const work=source.works.find(w=>w.id===input.workId);
      if (!work) throw new ConflictException();
      const check=async (session:ClientSession)=>{
        const preview=await classWork(m,session,path,course,source);
        if (!('rows' in preview) || preview.version!==input.version ||
          !preview.rows.some(r=>r.id===work.id && r.ordinal===input.ordinal && !r.issue)) throw new ConflictException();
        return preview.rows.find(r=>r.id===work.id)!.max;
      };
      await this.db.transaction(check);
      const submissions=await this.google.submissions(header,course,work.id);
      await this.recheckOwner(header,actor.id);
      return this.db.transaction(async session=>{
        const localMax=await check(session);
        const seats=new Map<string,string>();
        const people=await classParticipants(m,session,path,actor,seats);
        const result=await previewGrades(m,session,path.classId,course,work.id,compareSubmissions(work,submissions,people,localMax),seats,submissions,people);
        await record(this.db,{...actor.event,status:'success'},session);
        return result;
      });
    });
  }

  async matches(header:string,path:ClassroomPath,input?:MatchInput) {
    const {id:institutionId,classId} = path;
    const academicYear = Number(path.year);
    const actor = await this.actor(header,institutionId,academicYear,
      input?'class.matchStudents':'class.compareStudents',{collection:'classes',documentId:classId},classId);
    return this.auditClassroom(actor.event,async()=>{
      const m = this.db.models;
      const filter = {_id:classId,institutionId,academicYear};
      const group = await m.classes.findOne(filter).select('classroomCourseId revision');
      if (!group) throw new NotFoundException();
      if (!group.classroomCourseId || (input && (input.confirmed!==true || group.revision!==input.revision)))
        throw new ConflictException();
      const remote = await this.google.students(header,group.classroomCourseId);
      await this.recheckOwner(header,actor.id);
      try {
        if (input) {
          // autoIndex is disabled in development. Protect concurrent assignments across classes.
          await m.users.collection.createIndex({classroomUserId:1},{
            unique:true,partialFilterExpression:{classroomUserId:{$type:'string'}}
          });
        }
        return await this.db.transaction(async session=>{
          const current = await m.classes.findOne({...filter,revision:group.revision,
            classroomCourseId:group.classroomCourseId}).session(session);
          if (!current) throw new ConflictException();
          const courses=await m.courses.find({institutionId,academicYear,_id:{$in:current.courseIds},active:true})
            .select('grade section level shift').session(session);
          const prefixes=new Map(courses.filter(c=>c.level==='secondary' && c.shift==='morning')
            .map(c=>[String(c._id),String(c.grade)+c.section+' SM']));
          const seats = new Map<string,{courseId:string;enrollmentId:string}>();
          for (const id of current.courseIds) {
            const courseId=String(id);
            const roster=await readRoster(m,session,{...path,courseId},actor);
            for (const student of roster.students) {
              if (student.status!=='enrolled' || !student.enrollmentId) continue;
              if (seats.has(student.studentCode)) throw new ConflictException();
              seats.set(student.studentCode,{courseId,enrollmentId:student.enrollmentId});
            }
          }
          const users = await m.users.find({studentCode:{$in:[...seats.keys()]},systemRole:{$exists:false}})
            .select('studentCode profile.displayName classroomUserId').session(session);
          const local:LocalStudent[]=users.map(u=>({studentCode:u.studentCode,
            displayName:u.profile.displayName,prefix:prefixes.get(seats.get(u.studentCode)!.courseId),
            courseId:seats.get(u.studentCode)!.courseId,classroomUserId:u.classroomUserId}));
          const reserved = new Set<string>(await m.users.distinct('classroomUserId',{
            classroomUserId:{$in:remote.map(r=>r.userId)}
          }).session(session));
          const preview=compareRoster(remote,local,reserved);
          if (input) {
            checkPairs(preview,input.pairs);
            const enrollmentIds=input.pairs.map(p=>seats.get(p.studentCode)!.enrollmentId);
            const ids=await m.enrollments.distinct('studentMembershipId',{_id:{$in:enrollmentIds},status:'active'}).session(session);
            if (ids.length!==input.pairs.length) throw new ConflictException();
            await m.memberships.updateMany({_id:{$in:ids}},{$inc:{enrollmentRevision:1}},{session});
            const changed=await m.classes.updateOne({...filter,revision:input.revision},{$inc:{revision:1}},{session});
            if (!changed.matchedCount) throw new ConflictException();
            const saved=await m.users.bulkWrite(input.pairs.map(pair=>({updateOne:{
              filter:{studentCode:pair.studentCode,classroomUserId:{$exists:false},systemRole:{$exists:false}},
              update:{$set:{classroomUserId:pair.userId}}
            }})),{session});
            if (saved.matchedCount!==input.pairs.length) throw new ConflictException();
            for (const pair of input.pairs) local.find(s=>s.studentCode===pair.studentCode)!.classroomUserId=pair.userId;
          }
          await record(this.db,{...actor.event,status:'success'},session);
          return {revision:current.revision+(input?1:0),...(input?compareRoster(remote,local,reserved):preview)};
        });
      } catch (error) {
        if ((error as {code?:number}).code===11000) throw new ConflictException();
        throw error;
      }
    });
  }

  async classroom(header:string,path:ClassroomPath,input?:LinkInput) {
    const {id:institutionId,classId} = path;
    const academicYear = Number(path.year);
    const actor = await this.actor(header,institutionId,academicYear,
      input ? (input.courseId ? 'class.linkGoogle' : 'class.unlinkGoogle') : 'class.googleCourses',
      {collection:'classes',documentId:classId},classId);
    return this.auditClassroom(actor.event,async()=>{
      const models = this.db.models;
      const scope = {institutionId,academicYear};
      const filter = {...scope,_id:classId};
      const check = async (session:ClientSession) => {
        await requireCourseYear(models,session,institutionId,academicYear);
        const row = await models.classes.findOne(filter).session(session);
        if (!row) throw new NotFoundException();
        if (input && input.revision !== row.revision) throw new ConflictException();
        if (input?.courseId && (!await models.subjects.exists({institutionId,_id:row.subjectId,active:true}).session(session)
          || await models.courses.countDocuments({...scope,_id:{$in:row.courseIds},active:true}).session(session) !== row.courseIds.length))
          throw new ConflictException();
        return row;
      };
      await this.db.transaction(check);
      const catalog = input && !input.courseId ? {status:'unlinked',courses:[]} : await this.google.courses(header);
      await this.recheckOwner(header,actor.id);
      const selected = input?.courseId;
      if (selected && (this.linking.has(selected) ||
          !catalog.courses.some(c=>c.id===selected && c.courseState==='ACTIVE'))) throw new ConflictException();
      if (selected) this.linking.add(selected);
      try {
        return await this.db.transaction(async session=>{
          const row = await check(session);
          const reserved = new Set(await models.classes.distinct('classroomCourseId',{
            _id:{$ne:row._id},classroomCourseId:{$in:catalog.courses.map(c=>c.id)}
          }).session(session));
          if (input) {
            if (selected && reserved.has(selected)) throw new ConflictException();
            const change = selected ? {$set:{classroomCourseId:selected}} : {$unset:{classroomCourseId:1}};
            const updated = await models.classes.updateOne({...filter,revision:input.revision},
              {...change,$inc:{revision:1}},{session});
            if (!updated.matchedCount) throw new ConflictException();
          }
          await record(this.db,{...actor.event,status:catalog.status==='denied'?'denied':catalog.status==='offline'?'failed':'success'},session);
          return {status:catalog.status,revision:row.revision+(input?1:0),
            linkedId:input ? input.courseId : row.classroomCourseId ?? '',
            courses:catalog.courses.map(course=>({...course,reserved:reserved.has(course.id)}))};
        });
      } finally {
        if (selected) this.linking.delete(selected);
      }
    });
  }

  async registration(header:string,path:RosterPath,input:RegistrationInput | GroupRegistration) {
    const action='students' in input ? 'enroll' : input.action;
    const actor=await this.actor(header,path.id,Number(path.year),'class.'+action,
      {collection:'courses',documentId:path.courseId},path.classId);
    try {
      return await this.db.transaction(async session=>{
        const ids=await register(this.db.models,session,path,input);
        await this.db.models.auditEvents.insertMany(ids.map(documentId=>({
          ...actor.event,status:'success',target:{collection:'classEnrollments',documentId},createdAt:new Date(),
        })),{session,ordered:true});
        return readRoster(this.db.models,session,path,actor);
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }

  async drafts(header:string,path:GradebookPath,input:DraftInput) {
    const actor=await this.actor(header,path.id,Number(path.year),'grade.drafts',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async session=>{
      const result=await saveDrafts(this.db.models,session,path,input,actor);
      await record(this.db,{...actor.event,status:'success',affectedCount:result.saved,academicBefore:{revision:input.revision},
        academicAfter:{revision:input.revision+1}},session);
      return result;
    }));
  }

  async exclusions(header:string,path:GradebookPath,input:ExclusionInput) {
    const actor=await this.actor(header,path.id,Number(path.year),'activity.exclusions',
      {collection:'assessments',documentId:input.assessmentId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async session=>{
      const result=await changeExclusions(this.db.models,session,path,input,actor);
      await record(this.db,{...actor.event,status:'success',affectedCount:result.excluded+result.restored,academicBefore:{revision:input.revision},
        academicAfter:{revision:input.revision+1}},session);
      return result;
    }));
  }

  async activity(header:string,path:GradebookPath,input:ActivityInput) {
    const actor=await this.actor(header,path.id,Number(path.year),'activity.'+input.operation,
      {collection:'assessments',documentId:input.assessmentId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async session=>{
      const result=await manageActivity(this.db.models,session,path,input);
      await record(this.db,{...actor.event,action:'activity.'+result.operation,status:'success',academicBefore:result.before,academicAfter:result.after},session);
      return {operation:result.operation,code:result.after.name};
    }));
  }

  private readonly filling=new Set<string>();

  async noticeHistory(header:string,path:GradebookPath,query:NoticeHistoryQuery){
    const actor=await this.actor(header,path.id,Number(path.year),'notice.history',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async s=>{
      const {result}=await noticeHistory(this.db.models,s,path,actor.id,query);
      await this.recheckOwner(header,actor.id);
      await record(this.db,{...actor.event,status:'success',affectedCount:result.history.length},s);
      return result;
    }));
  }

  async retryNotice(header:string,path:GradebookPath,input:NoticeRetry){
    const actor=await this.actor(header,path.id,Number(path.year),'notice.retry',
      {collection:'notificationBatches',documentId:input.batchId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const {pushIds,inboxCount,affected}=await this.db.transaction(async s=>{
        const changes=await retryDeliveries(this.db.models,s,path,actor.id,input);
        await this.recheckOwner(header,actor.id);
        await record(this.db,{...actor.event,status:'success',affectedCount:changes.affected},s);
        return changes;
      });
      if(pushIds.length){
        try{await deliverPush(this.db.models,input.batchId,undefined,pushIds);}
        catch{console.warn('El reintento móvil quedó sin verificar. Revisa el historial.');}
      }
      return {batchId:input.batchId,inboxCount,pushCount:pushIds.length,affected};
    });
  }

  async previewNotice(header:string,path:GradebookPath,input:NoticeInput){
    const actor=await this.actor(header,path.id,Number(path.year),'notice.preview',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async s=>{
      const preview=await previewDispatch(this.db.models,s,path,actor.id,input);
      await this.recheckOwner(header,actor.id);
      await record(this.db,{...actor.event,status:'success',affectedCount:preview.recipientCount},s);
      return preview;
    }));
  }

  async confirmNotice(header:string,path:GradebookPath,input:ConfirmNotice){
    const actor=await this.actor(header,path.id,Number(path.year),'notice.confirm',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const commit=()=>this.db.transaction(async s=>{
        const result=await confirmDispatch(this.db.models,s,path,actor.id,input,()=>this.recheckOwner(header,actor.id));
        await record(this.db,{...actor.event,action:result.replayed?'notice.replay':'notice.confirm',
          target:{collection:'notificationBatches',documentId:result.batchId},
          status:'success',affectedCount:result.replayed?0:result.recipientCount},s);
        return result;
      });
      let result;
      try{result=await commit();}
      catch(error){
        if((error as {code?:number})?.code!==11000)throw error;
        throw new ConflictException({code:'noticeRequestConflict'});
      }
      // Never contact a transport within a transaction that MongoDB can retry.
      if(result.pushRequested && !result.replayed){
        try{await deliverPush(this.db.models,result.batchId);}
        catch{console.warn('No se completó el procesamiento de avisos móviles. La bandeja se conservó.');}
      }
      return result;
    });
  }

  async recipients(header:string,path:GradebookPath,query:NoticeQuery){
    const actor=await this.actor(header,path.id,Number(path.year),'notice.recipients',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async s=>{
      const {view}=await resolveRecipients(this.db.models,s,path,query,actor.id);
      await this.recheckOwner(header,actor.id);
      await record(this.db,{...actor.event,status:'success',affectedCount:view.recipientCount},s);
      const channel=await availableAndroid(this.db.models);
      if(channel && (query.kind==='announcement' || channel.verified || channel.gradePilot) &&
          view.recipients.some(r=>r.userId===channel.userId))
        return {...view,pushUserId:channel.userId};
      return view;
    }));
  }

  async verifyGrades(header:string,path:GradebookPath,input:VerifyRequest){
    const actor=await this.actor(header,path.id,Number(path.year),'sheet.verify',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const m=this.db.models;
      const scope=await this.db.transaction(s=>headerScope(m,s,path));
      if(!input.confirmed || this.filling.has(scope.fileId))throw new ConflictException();
      this.filling.add(scope.fileId);
      try{
        const [source,grids]=await Promise.all([this.google.work(header,scope.course),
          this.google.sheetSnapshot(header,scope.fileId,scope.links)]);
        await this.recheckOwner(header,actor.id);
        return await this.db.transaction(async s=>{
          const latest=await headerScope(m,s,path);
          if(latest.fileId!==scope.fileId || latest.revision!==scope.revision || latest.course!==scope.course ||
            latest.classRevision!==scope.classRevision)throw new ConflictException();
          const roster=await codeScope(m,s,path,actor.id);
          const book=await readGradebook(m,s,path,actor,true,true);
          const result=await publishVerified(m,s,[latest,roster,book,source,grids],input.keys,actor.id);
          await record(this.db,{...actor.event,status:'success',affectedCount:result.published},s);
          return result;
        });
      }finally{this.filling.delete(scope.fileId);}
    });
  }

  async syncGrades(header:string,path:GradebookPath,input:SyncRequest){
    const actor=await this.actor(header,path.id,Number(path.year),'sheet.sync',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      if(input.confirmed!==true || !input.keys.length)throw new ConflictException({code:'staleSync'});
      const confirmedAt=await this.auth.confirmOwner(header,actor.id,input.password);
      const m=this.db.models;
      const scope=await this.db.transaction(s=>headerScope(m,s,path));
      if(this.filling.has(scope.fileId))throw new ConflictException({code:'staleSync'});
      this.filling.add(scope.fileId);
      try{
        const load=async(reserved?:Awaited<ReturnType<typeof reserveGrades>>)=>{
          const [source,grids]=await Promise.all([this.google.work(header,scope.course),
            this.google.sheetSnapshot(header,scope.fileId,scope.links)]);
          await this.recheckOwner(header,actor.id);
          return this.db.transaction(async s=>{
            const latest=await headerScope(m,s,path);
            if(latest.fileId!==scope.fileId || latest.revision!==scope.revision || latest.course!==scope.course ||
              latest.classRevision!==scope.classRevision+(reserved?1:0))throw new ConflictException({code:'staleSync'});
            const roster=await codeScope(m,s,path,actor.id);
            const book=await readGradebook(m,s,path,actor,true,true);
            if(reserved){
              // Only this operation's locks may be compared against the approved snapshot.
              const locks=new Set(reserved.map(a=>String(a._id)));
              for(const student of book.students)for(const cell of student.cells){
                if(cell.draftStatus==='syncing' && cell.attemptId && locks.has(cell.attemptId))cell.draftStatus='approved';
                else cell.approvalStamp=undefined;
              }
            }
            const view=syncPreview(latest,roster,book,source,grids);
            const rows=approvedRows(latest,book,view,input.keys);
            if(reserved)await checkApprovals(m,s,latest,rows,actor.id,confirmedAt);
            const attempts=reserved??await reserveGrades(m,s,latest,rows,actor.id,confirmedAt);
            return {latest,roster,book,source,attempts};
          });
        };
        const {attempts}=await load();
        let dispatched=false;
        let written=0;
        try{
          const {latest,roster,book,source}=await load(attempts);
          // Minimize the interval between the last Sheets read and the external write.
          const fresh=await this.google.sheetSnapshot(header,latest.fileId,latest.links);
          const rows=approvedRows(latest,book,syncPreview(latest,roster,book,source,fresh),input.keys);
          await this.recheckOwner(header,actor.id);
          if(Date.now()-confirmedAt.getTime()>120000)throw new ConflictException({code:'staleSync'});
          dispatched=true;
          written=await this.google.sendApproved(header,scope.fileId,rows);
        }catch{
          await this.db.transaction(s=>finishGrades(m,s,attempts,dispatched?'unknown':'failed'));
          throw new ConflictException({code:dispatched?'uncertainSync':'staleSync'});
        }
        await this.db.transaction(async s=>{
          await finishGrades(m,s,attempts,'written');
          await record(this.db,{...actor.event,status:'success',affectedCount:written},s);
        });
        return {written,unchanged:attempts.length-written,awaitingVerification:attempts.length};
      }finally{this.filling.delete(scope.fileId);}
    });
  }

  async previewSync(header:string,path:GradebookPath,input?:ReviewRequest,daily=false){
    const actor=await this.actor(header,path.id,Number(path.year),input?'review.'+input.decision:daily?'review.daily':'sheet.syncPreview',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const m=this.db.models;
      const scope=await this.db.transaction(s=>headerScope(m,s,path));
      const [source,grids]=await Promise.all([this.google.work(header,scope.course),
        this.google.sheetSnapshot(header,scope.fileId,scope.links)]);
      await this.recheckOwner(header,actor.id);
      return this.db.transaction(async s=>{
        const latest=await headerScope(m,s,path);
        if(latest.fileId!==scope.fileId || latest.revision!==scope.revision || latest.course!==scope.course ||
           latest.classRevision!==scope.classRevision)throw new ConflictException({code:'stale'});
        const roster=await codeScope(m,s,path,actor.id);
        const book=await readGradebook(m,s,path,actor,true,true);
        const view=syncPreview(latest,roster,book,source,grids);
        if(input){
          await this.recheckOwner(header,actor.id);
          const result=await saveDecisions(m,s,latest,book,view,input,actor.id);
          await record(this.db,{...actor.event,status:'success',affectedCount:result.saved},s);
          return result;
        }
        const summary=daily?dailySummary(view):undefined;
        if(!daily)await attachTrace(m,s,book,view);
        await this.recheckOwner(header,actor.id);
        await record(this.db,{...actor.event,status:'success',affectedCount:summary?.pending},s);
        return summary??view;
      });
    });
  }

  async headers(header:string,path:GradebookPath,input:CodeRequest){
    const actor=await this.actor(header,path.id,Number(path.year),input.confirmed?'sheet.writeHeaders':'sheet.headers',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const load=()=>this.db.transaction(s=>headerScope(this.db.models,s,path));
      const scope=await load();
      if(input.confirmed && this.filling.has(scope.fileId))throw new ConflictException({code:'stale'});
      if(input.confirmed)this.filling.add(scope.fileId);
      try{
        const src=await this.google.work(header,scope.course);
        const latest=input.confirmed?await load():scope;
        if(latest.fileId!==scope.fileId || latest.course!==scope.course)throw new ConflictException({code:'stale'});
        const read=()=>this.google.headerGrid(header,latest.fileId,latest.links);
        const plan=planHeaders(latest,src,await read());
        await this.recheckOwner(header,actor.id);
        let result=plan;
        let written=0;
        if(input.confirmed){
          written=plan.changes.length;
          if(!written || input.stamp!==plan.stamp)throw new ConflictException({code:'stale'});
          await this.google.fillHeaders(header,latest.fileId,plan.changes);
          try{
            result=planHeaders(latest,src,await read());
            verifyHeaders(plan,result);
          }catch{throw new ConflictException({code:'unverified'});}
        }
        await record(this.db,{...actor.event,status:'success',...(written?{affectedCount:written}:{})});
        return {rows:result.rows,stamp:result.stamp,pending:result.changes.length,written,
          classId:latest.classId,ordinal:latest.ordinal,fileId:latest.fileId};
      }finally{if(input.confirmed)this.filling.delete(scope.fileId);}
    });
  }

  async codes(header:string,path:GradebookPath,input:CodeRequest){
    const actor=await this.actor(header,path.id,Number(path.year),input.confirmed?'sheet.fill':'sheet.codes',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const load=()=>this.db.transaction(s=>codeScope(this.db.models,s,path,String(actor.id)));
      const scope=await load();
      if(input.confirmed && this.filling.has(scope.fileId))throw new ConflictException({code:'staleCodes'});
      if(input.confirmed)this.filling.add(scope.fileId);
      try{
        const grid=await this.google.codeGrid(header,scope);
        const plan=codePlan(scope,grid);
        await this.recheckOwner(header,actor.id);
        let result=plan;
        let written=0;
        if(input.confirmed){
          written=plan.rows.filter(r=>r.status==='pending').length;
          if(!written || input.stamp!==plan.stamp)throw new ConflictException({code:'staleCodes'});
          const latest=await load();
          if(codePlan(latest,grid).stamp!==plan.stamp)throw new ConflictException({code:'staleCodes'});
          const fresh=codePlan(latest,await this.google.codeGrid(header,latest));
          if(fresh.stamp!==plan.stamp)throw new ConflictException({code:'staleCodes'});
          await this.google.fillCodes(header,latest.fileId,fresh.rows);
          try{
            result=codePlan(latest,await this.google.codeGrid(header,latest));
            verifyCodes(plan.rows,result.rows);
          }catch{throw new ConflictException({code:'unverified'});}
        }
        await record(this.db,{...actor.event,status:'success',...(written?{affectedCount:written}:{})});
        return {...result,written,classId:scope.classId,ordinal:scope.ordinal,fileId:scope.fileId};
      }finally{if(input.confirmed)this.filling.delete(scope.fileId);}
    });
  }

  async sheet(header:string,path:GradebookPath,input?:SheetRequest){
    const actor=await this.actor(header,path.id,Number(path.year),input?.confirmed?'sheet.link':input?'sheet.preview':'sheet.read',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,async()=>{
      const id=input && spreadsheetId(input.url);
      if(input && !id)throw new ConflictException({code:'invalidFile'});
      if(input)await this.db.transaction(s=>destinations(this.db.models,s,path));
      const file=id?await this.google.workbook(header,id):undefined;
      if(input?.confirmed){
        await this.recheckOwner(header,actor.id);
        await this.db.models.periods.createIndexes();
      }
      try{
        return await this.db.transaction(async session=>{
          if(input?.all && file){
            const {view,affected}=await batchDestinations(this.db.models,session,path,input,file);
            if(!input.confirmed)await record(this.db,{...actor.event,status:'success'},session);
            for(const g of affected)await record(this.db,{...actor.event,classId:g.id,target:{collection:'classes',documentId:g.id},
              status:'success',affectedCount:g.count,academicBefore:{revision:g.revision},academicAfter:{revision:g.revision+1}},session);
            return view;
          }
          const result=await destinations(this.db.models,session,path,input,file);
          await record(this.db,{...actor.event,status:'success',...(input?.confirmed?{affectedCount:result.links.length,
            academicBefore:{revision:input.classRevision},academicAfter:{revision:result.classRevision}}:{})},session);
          return result;
        });
      }catch(e){
        if((e as {code?:number}).code===11000)throw new ConflictException({code:'usedFile'});
        throw e;
      }
    });
  }

  async gradeAudit(header:string,path:GradebookPath) {
    const institutionId=path.id,academicYear=Number(path.year),ordinal=Number(path.ordinal),classId=path.classId;
    const actor=await this.actor(header,institutionId,academicYear,'grade.audit',{collection:'classes',documentId:classId},classId,ordinal);
    return this.auditClassroom(actor.event,()=>this.db.transaction(async session=>{
      const m=this.db.models,scope={institutionId,academicYear};
      await requireCourseYear(m,session,institutionId,academicYear);
      const period=await m.periods.findOne({...scope,ordinal}).session(session);
      if(!period || !await m.classes.exists({...scope,_id:classId,'gradingTerms.periodId':period._id}).session(session))
        throw new NotFoundException();
      const entries=await m.auditEvents.find({...scope,classId,ordinal,action:{$in:[
        'class.gradebook','grade.comparison','grade.drafts','activity.exclusions','activity.edit','activity.remove',
        'activity.archive','activity.delete','activity.restore','sheet.sync','sheet.verify','notice.recipients','notice.preview','notice.confirm','notice.replay','notice.history','notice.retry','review.daily','review.approved','review.rejected','sheet.syncPreview','sheet.headers','sheet.writeHeaders','sheet.codes','sheet.fill','sheet.read','sheet.preview','sheet.link','class.registerWork','class.importGrades',
        'class.replayImport','class.readSubmissions']}})
        .sort({createdAt:-1,_id:-1}).limit(100)
        .select('actorRole createdAt action status affectedCount academicBefore.revision academicAfter.revision').session(session).lean();
      await record(this.db,{...actor.event,status:'success'},session);
      return {...scope,classId,ordinal,entries:entries.map(e=>({role:e.actorRole,at:e.createdAt,action:e.action,
        status:e.status,count:e.affectedCount,before:e.academicBefore?.revision,after:e.academicAfter?.revision}))};
    }));
  }

  async gradebook(header:string,path:GradebookPath,comparison=false) {
    const actor=await this.actor(header,path.id,Number(path.year),comparison?'grade.comparison':'class.gradebook',
      {collection:'classes',documentId:path.classId},path.classId,Number(path.ordinal));
    return this.auditClassroom(actor.event,()=>this.db.transaction(async session=>{
      const result=await readGradebook(this.db.models,session,path,actor,comparison);
      await record(this.db,{...actor.event,status:'success'},session);
      return result;
    }));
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
        teacherId:row.teacherId?String(row.teacherId):null,courseIds}));
    }).catch(actor.denied);
  }

  async limits(header:string,institutionId:string,academicYear:number,input?:AnnualLimitsInput) {
    const scope={institutionId,academicYear};
    const actor=await this.actor(header,institutionId,academicYear,input?'limits.update':'limits.read');
    const m=this.db.models;
    return this.db.transaction(async session=>{
      const activeYear=await requireCourseYear(m,session,institutionId,academicYear);
      if (actor.assistant) {
        const member=await m.memberships.findOne({institutionId,userId:actor.id,active:true,roles:'assistant'}).session(session);
        if (!member || activeYear!==academicYear || !await m.classes.exists({...scope,
          grants:{$elemMatch:{membershipId:member._id,permissions:{$in:[...delegated]}}}
        }).session(session)) throw new NotFoundException();
      }
      const {anchor,rows,values}=await annualSettings(m,session,scope);
      if (!input) return {...scope,...values,classes:actor.assistant?undefined:values.classes};
      if (input.confirmed!==true || input.revision!==values.revision ||
          ![input.practice,input.exam].every(n=>Number.isSafeInteger(n) && n>0)) throw new ConflictException();
      const revision=values.revision+1;
      await m.periods.updateOne({_id:anchor._id},{$set:{
        annualPractice:input.practice,annualExam:input.exam,limitsRevision:revision
      }},{session});
      const limits={practice:input.practice,exam:input.exam};
      const operations=rows.map(row=>{
        applyLimits(row,limits);
        return {updateOne:{filter:{_id:row._id,...scope},update:{$set:{gradingTerms:row.gradingTerms},$inc:{revision:1}}}};
      });
      if (operations.length) await m.classes.bulkWrite(operations,{session});
      await record(this.db,{...actor.event,status:'success',
        ...(!values.mixed?{academicBefore:{revision:values.revision,terms:[{practice:values.practice,exam:values.exam}]}}:{}),
        academicAfter:{revision,terms:[limits]}},session);
      return {...scope,...limits,revision,configured:true,mixed:false,classes:rows.length};
    });
  }

  async create(header:string,institutionId:string,academicYear:number,input:ClassInput):Promise<ClassView> {
    const action='class.create';
    const {id:actorUserId}=await this.actor(header,institutionId,academicYear,action);
    const m=this.db.models;
    const scope={institutionId,academicYear};
    const {subjectId,teacherId,courseIds}=input;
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
      const {anchor,values}=await annualSettings(m,session,scope);
      if (values.mixed) throw new ConflictException();
      // Serialize with annual changes, including the first class of the year.
      await m.periods.updateOne({_id:anchor._id},{$inc:{assignmentRevision:1}},{session});
      const terms=periods.map(()=>({practice:values.practice,exam:values.exam}));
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
      return {...scope,id:String(row._id),subjectId,teacherId,courseIds};
    });
  }
}
