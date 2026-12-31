import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';

type Category = {code:string;maxPoints:number};
type Grading = {gradingTerms:{categories:Category[]}[]};
type Annual = {annualPractice?:number;annualExam?:number;limitsRevision?:number};
export type Limits = {practice:number;exam:number};

export function resolveLimits(anchor:Annual, classes:Grading[]) {
  const existing=classes.flatMap(row=>row.gradingTerms.map(term=>{
    const practice=term.categories.find(c=>c.code==='practice')?.maxPoints;
    const exam=term.categories.find(c=>c.code==='exam')?.maxPoints;
    if (!practice || !exam) throw new ConflictException();
    return {practice,exam};
  }));
  const configured=anchor.annualPractice!==undefined && anchor.annualExam!==undefined;
  const fallback={practice:40,exam:45};
  const base=configured ? {practice:anchor.annualPractice!,exam:anchor.annualExam!} : existing[0] ?? fallback;
  const mixed=existing.some(t=>t.practice!==base.practice || t.exam!==base.exam);
  return {...(mixed && !configured ? fallback : base),mixed,revision:anchor.limitsRevision ?? 0,
    configured,classes:classes.length};
}

// The first period is stable even when a different trimester is active.
export async function annualSettings(models:DatabaseService['models'],session:ClientSession,
  scope:{institutionId:string;academicYear:number}) {
  const anchor=await models.periods.findOne({...scope,ordinal:1}).session(session);
  if (!anchor) throw new ConflictException();
  const rows=await models.classes.find(scope).select('gradingTerms').session(session);
  return {anchor,rows,values:resolveLimits(anchor,rows)};
}

export function applyLimits(row:Grading, limits:Limits) {
  for (const term of row.gradingTerms) {
    for (const category of term.categories) {
      if (category.code==='practice' || category.code==='exam') category.maxPoints=limits[category.code];
    }
  }
}
