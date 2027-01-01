import { mobileFailure } from './mobile-audit';
import { ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { AcademicService } from '../academic/academic.service';
import { AuthService } from '../auth/auth.service';
import { record } from '../audit/record';
import { gradeNotice, inboxAccess } from './notice-rules';

type Filter={periodId?:string;subjectId?:string};

@Injectable()
export class InboxService {
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService,
    private readonly academic:AcademicService){}

  async list(header:string,filter:Filter,notificationIds?:string[]){
    const actor=await this.auth.authenticate(header);
    const action=notificationIds?'notice.markRead':'notice.inbox';
    try{
      return await this.query(header,actor,action,filter,notificationIds);
    }catch(error){
      await mobileFailure(this.db,actor,action,error);
      throw error;
    }
  }

  private async query(header:string,actor:Awaited<ReturnType<AuthService['authenticate']>>,
    action:string,filter:Filter,notificationIds?:string[]){
    const context=await this.academic.forStudent(actor,filter.periodId);
    const periodId=context.selectedPeriodId;
    const userId=actor.user._id;
    const student={userId:String(userId),channel:actor.user.session.channel,
      active:actor.user.active===true,student:!!actor.scope.membershipId && !actor.scope.systemRole};
    const seats=new Map(context.enrollments.flatMap(e=>e.classes.map(c=>
      [String(c.classEnrollmentId),{classId:String(c.classId),courseId:String(e.course.id)}] as const)));
    const m=this.db.models;
    return this.db.transaction(async session=>{
      const now=new Date();
      const notices=await m.notifications.find({userId,status:{$in:['delivered','read']},deliveredAt:{$lte:now}})
        .select('userId notificationBatchId kind status deliveredAt readAt classEnrollmentId courseId')
        .sort({deliveredAt:-1,_id:-1}).session(session);
      const batches=await m.notificationBatches.find({_id:{$in:notices.map(n=>n.notificationBatchId)},
        periodId,authorType:'owner',channels:'inbox'})
        .select('classId kind subject title message').session(session);
      const byBatch=new Map(batches.map(b=>[String(b._id),b]));
      const classes=await m.classes.find({_id:{$in:batches.map(b=>b.classId)},
        institutionId:context.institution.id,academicYear:context.academicYear}).select('subjectId').session(session);
      const subjects=new Map(classes.map(c=>[String(c._id),String(c.subjectId)]));
      const all=notices.flatMap(n=>{
        const batch=byBatch.get(String(n.notificationBatchId));
        if(!batch || batch.kind!==n.kind || !['grades','announcement'].includes(n.kind) ||
          !batch.subject?.trim() || !batch.title || !batch.message || !n.deliveredAt)return [];
        const seat=seats.get(String(n.classEnrollmentId));
        const access=inboxAccess(student,{userId:String(n.userId),kind:n.kind,
          delivered:n.status==='delivered'||n.status==='read'},
          !!seat && seat.classId===String(batch.classId) && seat.courseId===String(n.courseId));
        if(!access.visible)return [];
        // Historical messages retain the subject label even after a transfer.
        const content=n.kind==='grades'?gradeNotice(batch.subject):{title:batch.title,message:batch.message};
        return [{id:String(n._id),kind:n.kind,subject:batch.subject,subjectId:subjects.get(String(batch.classId)),
          ...content,deliveredAt:n.deliveredAt,readAt:n.status==='read'?n.readAt:null,
          ...(access.openGrades?{gradeTarget:{classEnrollmentId:n.classEnrollmentId,periodId}}:{})}];
      });
      const items=filter.subjectId?all.filter(n=>n.subjectId===filter.subjectId?.toLowerCase()):all;
      const current=await this.auth.authenticate(header);
      if(String(current.user._id)!==String(userId) || current.user.session.channel!=='mobile' ||
        current.scope.systemRole || String(current.scope.membershipId)!==String(actor.scope.membershipId))
        throw new UnauthorizedException();
      let markedCount=0;
      if(notificationIds){
        const selected=new Set(notificationIds.map(id=>id.toLowerCase()));
        const matches=items.filter(n=>selected.has(n.id));
        if(matches.length!==selected.size)throw new NotFoundException();
        const unread=matches.filter(n=>!n.readAt);
        if(unread.length){
          const result=await m.notifications.updateMany({userId,_id:{$in:unread.map(n=>n.id)},
            status:'delivered',readAt:null},{$set:{status:'read',readAt:now}},{session});
          if(result.modifiedCount!==unread.length)throw new ConflictException();
          markedCount=result.modifiedCount;
          for(const item of unread)item.readAt=now;
        }
      }
      await record(this.db,{actorUserId:userId,actorRole:'student',institutionId:context.institution.id,
        academicYear:context.academicYear,action,
        target:{collection:'periods',documentId:periodId},status:'success',
        affectedCount:notificationIds?markedCount:items.length},session);
      return {periodId,items,unreadCount:items.filter(n=>!n.readAt).length,
        periodUnreadCount:all.filter(n=>!n.readAt).length,...(notificationIds?{markedCount}:{})};
    });
  }
}
