// Pure controls for the quarterly template. Inputs must come from server-side checks.
export function studentCodeAction(activeInCourse:boolean,uniqueMatch:boolean,code:string,current:string){
  if(!activeInCourse)return 'skip';
  if(!uniqueMatch || !code.trim() || (current && current!==code))return 'review';
  return current===code?'keep':'propose';
}

export function headerPlan(category:'practice'|'exam',number:number,title:string,dueDate:string|null){
  const columns=category==='practice'?'MNOPQRS':category==='exam'?'GHIJK':'';
  if(!Number.isSafeInteger(number) || number<1 || number>columns.length || !title.trim())return null;
  const column=columns[number-1];
  const code=(category==='practice'?'P':'E')+number;
  return {column,title:{cell:column+'5',value:code+' '+title.trim()},
    date:dueDate?.trim()?{cell:column+'4',value:dueDate}:null,warnMissingDate:!dueDate?.trim()};
}

type Revision={
  gradeId:string;revision:number;mappingId:string;mappingVersion:number;
  studentCode:string;cell:string;score:number;
};
type Context={
  current:Revision;approved?:Revision;published:number|null;maximum:number;
  enrolled:boolean;assigned:boolean;conflict:boolean;targetValid:boolean;
  decision:'approved'|'pending'|'rejected'|'superseded';
  ownerConfirmed:boolean;
  attempt?:{sent:Revision;status:'started'|'written'|'verified'|'unknown'|'failed'|'mismatch';read?:Revision};
};
function matches(a:Revision,b?:Revision){
  return !!b && a.gradeId===b.gradeId && a.revision===b.revision && a.mappingId===b.mappingId &&
    a.mappingVersion===b.mappingVersion && a.studentCode===b.studentCode && a.cell===b.cell && a.score===b.score;
}

// Models one revision. It never writes a cell or changes the persisted publication.
export function syncControl(ctx:Context){
  const {current:c,attempt}=ctx;
  const hold=(state:string)=>({state,visible:ctx.published});
  if(ctx.decision==='rejected')return hold('rejected');
  if(!ctx.enrolled || !ctx.assigned)return hold('excluded');
  if(ctx.conflict || !ctx.targetValid || !c.gradeId || !c.mappingId || !c.studentCode.trim() ||
    !Number.isSafeInteger(c.revision) || c.revision<1 || !Number.isSafeInteger(c.mappingVersion) || c.mappingVersion<1 ||
    !/^[G-KM-S][1-9][0-9]*$/.test(c.cell) || Number(c.cell.slice(1))<6 ||
    !Number.isFinite(c.score) || !Number.isFinite(ctx.maximum) || c.score<1 || c.score>ctx.maximum)return hold('review');
  if(ctx.decision!=='approved' || !ctx.ownerConfirmed || !matches(c,ctx.approved))return hold('approvalRequired');
  if(!attempt)return hold('ready');
  if(!matches(c,attempt.sent))return hold('review');
  if(attempt.status!=='verified')return hold(attempt.status);
  if(!matches(c,attempt.read))return hold('mismatch');
  return {state:'verified',visible:c.score};
}
