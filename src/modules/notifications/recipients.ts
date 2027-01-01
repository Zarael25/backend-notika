import {BadRequestException,ConflictException,NotFoundException} from '@nestjs/common';
import type {ClientSession} from 'mongoose';
import type {DatabaseService} from '../../database/database.service';
import type {GradebookPath,NoticeQuery} from '../classes/class.dto';
import {readRoster} from '../classes/roster';
import {requireCourseYear} from '../courses/course.rules';
import {publicationCheck} from '../grades/publication-check';
import {noticeTargets} from './notice-rules';

type Models=DatabaseService['models'];
type Person=Parameters<typeof noticeTargets>[1][number] & {
  displayName:string;studentCode:string;listNumber:number;
};
type Category={categoryId:unknown;active:boolean};
type Evidence={userId:string;classEnrollmentId:string;version:number};

// This read can be repeated in the confirmation transaction. Never accept
// recipient identities or publication versions supplied by the browser as proof.
export async function resolveRecipients(m:Models,s:ClientSession,path:GradebookPath,query:NoticeQuery,owner:string){
  const {classId,id:institutionId}=path;
  const academicYear=Number(path.year),ordinal=Number(path.ordinal);
  const scope={institutionId,academicYear};
  if(query.kind==='announcement' && query.activityId)throw new BadRequestException();
  if(await requireCourseYear(m,s,institutionId,academicYear)!==academicYear)throw new NotFoundException();
  const periods=await m.periods.find(scope).session(s);
  const period=periods.find(p=>p.ordinal===ordinal);
  const group=await m.classes.findOne({...scope,_id:classId}).session(s);
  const term=group?.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===period?.id);
  const currentOrdinal=periods.find(p=>p.isCurrent)?.ordinal;
  if(!group || !term || !period || !currentOrdinal)throw new NotFoundException();
  const subject=await m.subjects.findOne({_id:group.subjectId,institutionId,active:true}).session(s);
  if(!subject)throw new NotFoundException();
  const courses=await m.courses.find({...scope,active:true,_id:{$in:group.courseIds}})
    .sort({grade:1,section:1,shift:1}).session(s);
  const selected=courses.filter(c=>!query.courseId || c.id===query.courseId.toLowerCase());
  if(!selected.length)throw new NotFoundException();
  const people:Person[]=[];
  for(const course of selected){
    const seats=new Map<string,string>();
    const roster=await readRoster(m,s,{...path,courseId:course.id},{id:owner,assistant:false},seats);
    const enrolled=roster.students.filter(p=>p.status==='enrolled' && p.enrollmentId);
    const users=await m.users.find({studentCode:{$in:enrolled.map(p=>p.studentCode)},active:true,
      systemRole:{$exists:false}}).select('studentCode').session(s);
    const accounts=new Map(users.map(u=>[u.studentCode,u.id]));
    for(const student of enrolled){
      const userId=accounts.get(student.studentCode),enrollmentId=seats.get(student.studentCode);
      if(!userId || !enrollmentId)continue;
      people.push({userId,enrollmentId,classId,courseId:course.id,activeAccount:true,enrolled:true,
        studentCode:student.studentCode,displayName:student.displayName,listNumber:student.listNumber,publications:[]});
    }
  }
  if(new Set(people.map(p=>p.userId)).size!==people.length)throw new ConflictException();
  const context={classId,periodId:period._id};
  const activities=query.kind==='grades'?await m.assessments.find({...context,active:true,
    categoryId:{$in:term.categories.filter((c:Category)=>c.active).map((c:Category)=>c.categoryId)}})
    .select('code title maxScore excludedSeats').sort({code:1}).session(s):[];
  const chosen=activities.filter(a=>!query.activityId || a.id===query.activityId.toLowerCase());
  if(query.activityId && !chosen.length)throw new NotFoundException();
  const verifiedGrades=new Map<string,Evidence>();
  const bySeat=new Map(people.map(p=>[p.enrollmentId,p]));
  if(people.length && chosen.length){
    const grades=await m.grades.find({classEnrollmentId:{$in:[...bySeat.keys()]},assignmentStatus:'assigned',
      assessmentId:{$in:chosen.map(a=>a._id)},'published.publishedAt':{$lte:new Date()}})
      .select('classEnrollmentId assessmentId published').session(s);
    const verified=await publicationCheck(m,context,grades.map(g=>g.published.syncAttemptId),people.map(p=>p.studentCode),s);
    // A pending or failed delivery belongs to the original batch's retry flow.
    const prior=await m.notifications.find({userId:{$in:people.map(p=>p.userId)},
      'gradeVersions.gradeId':{$in:grades.map(g=>g._id)}}).select('userId gradeVersions').session(s);
    const reserved=new Set(prior.flatMap(n=>n.gradeVersions.map((v:{gradeId:unknown;version:number})=>
      [n.userId,v.gradeId,v.version].join(':'))));
    const byActivity=new Map(chosen.map(a=>[a.id,a]));
    for(const g of grades){
      const person=bySeat.get(String(g.classEnrollmentId)),a=byActivity.get(String(g.assessmentId));
      const pub=g.published;
      if(!person || !a || a.excludedSeats?.some((seat:unknown)=>String(seat)===person.enrollmentId) ||
        !Number.isSafeInteger(pub.version) || pub.version<1 || pub.version>pub.revision ||
        !verified(g._id,pub,a.maxScore,person.studentCode))continue;
      const notified=reserved.has([person.userId,g.id,pub.version].join(':'));
      if(!notified)verifiedGrades.set(g.id,{userId:person.userId,classEnrollmentId:person.enrollmentId,version:pub.version});
      person.publications.push({gradeId:g.id,activityId:a.id,version:pub.version,assigned:true,verified:true,notified});
    }
  }
  const targets=noticeTargets({kind:query.kind,classId,courseIds:selected.map(c=>c.id),
    selectedUsers:people.map(p=>p.userId)},people);
  const eligible=new Set(targets.map(t=>t.userId));
  const recipients=people.filter(p=>eligible.has(p.userId)).map(p=>({
    userId:p.userId,studentCode:p.studentCode,displayName:p.displayName,listNumber:p.listNumber,courseId:p.courseId,
    activityIds:p.publications.filter(v=>!v.notified).map(v=>v.activityId),
  }));
  const view={...scope,classId,ordinal,currentOrdinal,periodId:period.id,subject:subject.name,kind:query.kind,
    courses:courses.map(c=>({id:c.id,grade:c.grade,section:c.section,shift:c.shift})),
    activities:activities.map(a=>({id:a.id,code:a.code,title:a.title})),
    eligibleCount:people.length,recipientCount:recipients.length,pendingCount:verifiedGrades.size,recipients};
  const withoutPending=people.filter(p=>!eligible.has(p.userId)).map(p=>p.userId);
  return {view,people,targets,verifiedGrades,withoutPending,classRevision:group.revision};
}
