import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { requireCourseYear } from '../courses/course.rules';
import type { ExclusionInput, GradebookPath } from './class.dto';
import { classParticipants } from './submissions';

export function applyExclusions(current:unknown[],eligible:Set<string>,input:ExclusionInput) {
  const result=new Set(current.map(String));
  const changes=[...input.exclude,...input.restore];
  if(!input.confirmed || !changes.length || new Set(changes).size!==changes.length ||
    changes.some(id=>!eligible.has(id)) || input.exclude.some(id=>result.has(id)) ||
    input.restore.some(id=>!result.has(id))) throw new ConflictException();
  for(const id of input.exclude) result.add(id);
  for(const id of input.restore) result.delete(id);
  return [...result];
}

export async function changeExclusions(m:DatabaseService['models'],session:ClientSession,path:GradebookPath,
  input:ExclusionInput,actor:{id:string;assistant:boolean}) {
  const scope={institutionId:path.id,academicYear:Number(path.year)};
  await requireCourseYear(m,session,path.id,scope.academicYear);
  const group=await m.classes.findOne({...scope,_id:path.classId}).session(session);
  if(!group || !await m.subjects.exists({institutionId:path.id,_id:group.subjectId,active:true}).session(session))
    throw new NotFoundException();
  if(group.revision!==input.revision) throw new ConflictException();
  const period=await m.periods.findOne({...scope,ordinal:Number(path.ordinal)}).session(session);
  if(!period || !group.gradingTerms.some((t:{periodId:unknown})=>String(t.periodId)===period.id))
    throw new NotFoundException();
  const activity=await m.assessments.findOne({_id:input.assessmentId,classId:group._id,periodId:period._id,active:true}).session(session);
  if(!activity) throw new NotFoundException();
  const seats=new Map<string,string>();
  await classParticipants(m,session,path,actor,seats);
  activity.excludedSeats=applyExclusions(activity.excludedSeats??[],new Set(seats.values()),input);
  const locked=await m.classes.updateOne({_id:group._id,revision:input.revision},{$inc:{revision:1}},{session});
  if(locked.matchedCount!==1) throw new ConflictException();
  await activity.save({session});
  return {excluded:input.exclude.length,restored:input.restore.length};
}
