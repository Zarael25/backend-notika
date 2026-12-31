import { categoryControl, subtotalControl, type EvaluationCell } from '../grades/evaluation-rules';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';
import { delegated } from '../access/access.service';
import { classParticipants } from './submissions';
import type { GradebookPath } from './class.dto';

type Grade={
  rejectedRevision?:number;revision?:number;assignmentStatus:string; original?:{score:number;basis?:string};
  draft?:{score?:number;result?:string;status:string;source:string}; published?:{score:number;result:string};
  hasDiscrepancy?:boolean;
};
type Reading={status:string;delivery?:string;reason?:string;observed?:number;readAt:Date};

export function savedCell(grade?:Grade,reading?:Reading,localExcluded=false) {
  const unassigned=grade?.assignmentStatus==='unassigned' || (!grade && reading?.status==='ignored');
  const conflict=grade?.hasDiscrepancy || reading?.status==='invalid' || reading?.status==='ambiguous' ||
    (!!grade && !!reading && unassigned!==(reading.status==='ignored'));
  const status=localExcluded?'unassigned':conflict?'review':unassigned?'unassigned':!grade && !reading?'missing':
    grade?.draft?.source==='manual'?(grade.draft.result==='pendingGrade'?'pendingGrade':'graded'):
    grade?.published && !grade.draft?'graded':
    reading?.delivery==='pendingDelivery'?'pendingDelivery':reading?.delivery==='pendingGrade'?'pendingGrade':
    grade?.draft || grade?.original || grade?.published?'graded':'review';
  return {status,localExcluded,rejected:!!grade?.rejectedRevision && grade.revision===grade.rejectedRevision && !grade.draft,original:grade?.original?.score,basis:grade?.original?.basis,
    draftResult:grade?.draft?.result,draft:grade?.draft?.score,draftStatus:grade?.draft?.status,source:grade?.draft?.source,
    published:grade?.published?.score,result:grade?.published?.result,
    observed:reading?.observed,reason:reading?.reason,readAt:reading?.readAt};
}

type Version='summary'|'original'|'draft'|'published';
type Cell=ReturnType<typeof savedCell>;

function controlCell(assessmentId:string,c:Cell,version:Version):EvaluationCell {
  if(c.localExcluded || c.status==='unassigned') return {assessmentId,status:'unassigned'};
  if(c.status==='missing' || (c.status==='review' && version!=='published')) return {assessmentId,status:'review'};
  if(c.rejected && version==='summary' && c.published==null)return {assessmentId,status:'unassigned'};
  const source=version==='summary'?(c.draft!=null || c.draftResult==='pendingGrade'?'draft':
    c.published!=null?'published':'original'):version;
  if(source==='draft' && c.draftResult==='pendingGrade') return {assessmentId,status:'pendingGrade'};
  if((source==='original' || (source==='draft' && c.source!=='manual')) &&
      (c.basis==='pendingDelivery' || c.status==='pendingDelivery') && c[source]===1)
    return {assessmentId,status:'pendingDelivery'};
  const score=c[source];
  if(score==null) return {assessmentId,status:c.status==='pendingGrade'?'pendingGrade':'review'};
  return {assessmentId,status:'graded',score};
}

export function gradeControls(activities:{id:string;category:string}[],cells:Cell[],limits:Record<string,number>){
  const calculate=(version:Version)=>{
    const group=(category:string)=>categoryControl(activities.flatMap((a,i)=>
      a.category===category?[controlCell(a.id,cells[i],version)]:[]),limits[category]);
    const practice=group('practice'),exam=group('exam');
    return {practice,exam,subtotal:subtotalControl(practice,exam)};
  };
  return {summary:calculate('summary'),original:calculate('original'),draft:calculate('draft'),published:calculate('published')};
}

export async function readGradebook(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,
  actor:{id:string;assistant:boolean},comparison=false,forReview=false) {
  const {classId,id:institutionId}=path;
  const academicYear=Number(path.year),ordinal=Number(path.ordinal);
  const scope={institutionId,academicYear};
  const current=await requireCourseYear(m,session,institutionId,academicYear);
  const filter:Record<string,unknown>={...scope,_id:classId};
  let memberId="";
  if(actor.assistant){
    const member=await m.memberships.findOne({institutionId,userId:actor.id,active:true,roles:'assistant'}).session(session);
    if(!member || current!==academicYear) throw new NotFoundException();
    memberId=member.id;
    filter.grants={$elemMatch:{membershipId:member._id,permissions:comparison?'compareGrades':{$in:[...delegated]}}};
  }
  const group=await m.classes.findOne(filter).session(session);
  if(!group || !await m.subjects.exists({_id:group.subjectId,institutionId,active:true}).session(session))
    throw new NotFoundException();
  const canEdit=!actor.assistant || group.grants.some((g:{membershipId:unknown;permissions:string[]})=>
    String(g.membershipId)===memberId && g.permissions.includes('prepareAdjustments'));
  const period=await m.periods.findOne({...scope,ordinal}).session(session);
  const term=period && group.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===period.id);
  if(!term) throw new NotFoundException();
  const seats=new Map<string,string>();
  const people=await classParticipants(m,session,path,actor,seats);
  if(people.length!==seats.size || new Set(seats.values()).size!==people.length) throw new ConflictException();
  const all=await m.assessments.find({classId,periodId:period._id}).session(session);
  const saved=all.filter(a=>a.active);
  const archived=actor.assistant?[]:all.filter(a=>!a.active && a.archivedExternalId).map(a=>({
    id:a.id,code:a.code,title:a.title,max:a.maxScore,category:a.code.startsWith('TP')?'practice':'exam',
    origin:'classroom',linked:false
  }));
  const limits=Object.fromEntries(term.categories.map((c:{code:string;maxPoints:number})=>[c.code,c.maxPoints]));
  const averageVisible=Object.fromEntries(term.categories.map((c:{code:string;averageVisible:boolean})=>[c.code,!!c.averageVisible]));
  const activities=saved.map(a=>{
    const category=term.categories.find((c:{categoryId:unknown})=>String(c.categoryId)===String(a.categoryId));
    if(!category) throw new ConflictException();
    const linked=!!group.classroomCourseId && !!a.externalId?.startsWith('classroom:'+group.classroomCourseId+':');
    return {id:a.id,code:a.code,title:a.title,max:a.maxScore,category:category.code as 'practice'|'exam',
      linked,origin:a.externalId?.startsWith('classroom:')?'classroom':'manual'};
  }).sort((a,b)=>a.category===b.category?a.code.localeCompare(b.code,'es',{numeric:true}):a.category==='practice'?-1:1);
  const query={assessmentId:{$in:saved.map(a=>a._id)},classEnrollmentId:{$in:[...seats.values()]}};
  const grades=await m.grades.find(query).select('assessmentId classEnrollmentId assignmentStatus revision rejectedRevision approvalStamp approvedReviewItemId latestSyncAttemptId original draft published hasDiscrepancy').session(session);
  const history=await m.gradeHistory.find({gradeId:{$in:grades.map(g=>g._id)},actorUserId:{$exists:true},action:'proposed'})
    .select('gradeId revision score previousScore result reason createdAt actorRole').sort({revision:-1}).session(session);
  const changes=new Map<string,Record<string,unknown>[]>();
  for(const entry of history){
    const key=String(entry.gradeId);
    if(!changes.has(key)) changes.set(key,[]);
    changes.get(key)!.push({score:entry.score,previous:entry.previousScore,result:entry.result,
      reason:entry.reason,date:entry.createdAt,role:entry.actorRole});
  }
  const readings=await m.importRows.find({...query,delivery:{$ne:'localExcluded'}}).select('assessmentId classEnrollmentId status delivery reason observed readAt')
    .sort({readAt:-1,_id:-1}).session(session);
  const key=(row:{assessmentId:unknown;classEnrollmentId:unknown})=>String(row.assessmentId)+':'+String(row.classEnrollmentId);
  const byCell=new Map(grades.map(g=>[key(g),g]));
  if(byCell.size!==grades.length) throw new ConflictException();
  const latest=new Map<string,Reading>();
  for(const row of readings) if(!latest.has(key(row))) latest.set(key(row),row);
  const excluded=new Map(saved.map(a=>[a.id,new Set<string>((a.excludedSeats??[]).map(String))]));
  const students=people.map(({googleId,...student})=>{
    const seat=seats.get(student.studentCode);
    if(!seat) throw new ConflictException();
    const cells=activities.map(a=>{
      const k=a.id+':'+seat;
      const grade=byCell.get(k);
      return {...savedCell(grade,latest.get(k),excluded.get(a.id)?.has(seat)),history:changes.get(grade?.id),
        ...(forReview && grade?{publicationVersion:grade.published?.version,gradeId:grade.id,historyId:grade.draft?.gradeHistoryId?.toString(),approvalStamp:grade.approvalStamp,approvalId:grade.approvedReviewItemId?.toString(),attemptId:grade.latestSyncAttemptId?.toString()}:{}),
        ...(comparison && grade?{revision:grade.revision,draftRevision:grade.draft?.revision,
          publishedRevision:grade.published?.revision,publishedAt:grade.published?.publishedAt}: {})};
    });
    return {...student,...(canEdit?{seatId:seat}:{}),linked:!!googleId,cells,controls:gradeControls(activities,cells,limits)};
  });
  return {averageVisible,canEdit,institutionId,academicYear,classId,ordinal,revision:group.revision,limits,archived,subjectId:String(group.subjectId),
    classroomLinked:!!group.classroomCourseId,activities,students};
}
