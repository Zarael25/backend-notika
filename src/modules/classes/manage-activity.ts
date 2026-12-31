import { ActivityConflict } from '../../common/api';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';
import type { ActivityInput, GradebookPath } from './class.dto';
import { canonical } from './work';

type Category={code:string;categoryId:unknown;active:boolean;maxPoints:number};
type Existing={code:string;active:boolean;externalId?:string;archivedExternalId?:string;maxScore:number;sourceMax?:number};

export function activityChange(activity:Existing,input:ActivityInput,categories:Category[],taken:string[],
  hasHistory:boolean,highest:number) {
  const remove=input.operation==='remove';
  const restore=input.operation==='restore';
  const link=restore?activity.archivedExternalId:activity.externalId;
  if(!input.confirmed || !link?.startsWith('classroom:') || activity.active===restore)
    throw new ConflictException('invalidActivity');
  if(remove) return {operation:hasHistory?'archive' as const:'delete' as const,code:activity.code,link};
  const category=categories.find(c=>c.code===input.category && c.active);
  if(!category || !Number.isSafeInteger(input.number) || input.number<1) throw new ConflictException('invalidCategory');
  const code=(category.code==='practice'?'TP':'EX')+String(input.number).padStart(2,'0');
  if(taken.some(value=>canonical(value)===canonical(code))) throw new ActivityConflict('duplicateCode');
  if(highest>category.maxPoints) throw new ActivityConflict('aboveMaximum');
  return {operation:input.operation,code,link,categoryId:category.categoryId,maxScore:category.maxPoints,
    sourceMax:activity.sourceMax??activity.maxScore};
}

export async function manageActivity(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,input:ActivityInput) {
  const scope={institutionId:path.id,academicYear:Number(path.year)};
  await requireCourseYear(m,session,path.id,scope.academicYear);
  const group=await m.classes.findOne({...scope,_id:path.classId}).session(session);
  if(!group || !await m.subjects.exists({_id:group.subjectId,institutionId:path.id,active:true}).session(session))
    throw new NotFoundException();
  if(group.revision!==input.revision) throw new ConflictException('stale');
  const period=await m.periods.findOne({...scope,ordinal:Number(path.ordinal)}).session(session);
  const term=period && group.gradingTerms.find((t:{periodId:unknown})=>String(t.periodId)===period.id);
  if(!term) throw new NotFoundException();
  const context={classId:group._id,periodId:period._id};
  const activity=await m.assessments.findOne({...context,_id:input.assessmentId}).session(session);
  if(!activity) throw new NotFoundException();
  const others=await m.assessments.find({...context,_id:{$ne:activity._id},active:true}).select('code').session(session);
  const assessmentId=activity._id;
  const grades=await m.grades.find({assessmentId}).select('original.score draft.score published.score').session(session);
  const highest=grades.reduce((max,g)=>Math.max(max,g.original?.score??0,g.draft?.score??0,g.published?.score??0),0);
  const history=grades.length>0 || !!await m.importRows.exists({assessmentId}).session(session) ||
    !!await m.sheetMappings.exists({'columns.assessmentId':assessmentId}).session(session);
  const change=activityChange(activity,input,term.categories,others.map(a=>a.code),history,highest);
  if(change.operation==='restore' && (!group.classroomCourseId || !change.link.startsWith('classroom:'+group.classroomCourseId+':') ||
    await m.assessments.exists({classId:group._id,externalId:change.link}).session(session)))
    throw new ActivityConflict('differentCourse');
  const before={revision:input.revision,name:activity.code,active:activity.active};
  const lock=await m.classes.updateOne({_id:group._id,revision:input.revision},{$inc:{revision:1}},{session});
  if(lock.matchedCount!==1) throw new ConflictException('stale');
  if(change.operation==='delete') await activity.deleteOne({session});
  else {
    if(change.operation==='archive'){
      activity.archivedExternalId=change.link;
      activity.externalId=undefined;
      activity.active=false;
    } else if('categoryId' in change) {
      activity.externalId=change.link;
      activity.archivedExternalId=undefined;
      activity.active=true;
      activity.code=change.code;
      activity.categoryId=change.categoryId;
      activity.maxScore=change.maxScore;
      activity.sourceMax=change.sourceMax;
    }
    await activity.save({session});
  }
  return {operation:change.operation,before,after:{revision:input.revision+1,name:change.code,active:change.operation!=='archive' && change.operation!=='delete'}};
}
