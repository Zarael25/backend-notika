// Control cases for M13.01. Inputs are facts resolved by the server, never client claims.
type Publication = {
  gradeId: string;
  activityId: string;
  version: number;
  verified: boolean;
  assigned: boolean;
  notified: boolean;
};
type Recipient = {
  userId: string;
  enrollmentId: string;
  classId: string;
  courseId: string;
  activeAccount: boolean;
  enrolled: boolean;
  publications: Publication[];
};
type Selection = {
  classId: string;
  courseIds: string[];
  selectedUsers: string[];
} & ({kind:'grades';activityId?:string} | {kind:'announcement'});

// Publications must already be scoped to the requested term and active activities.
export function noticeTargets(selection:Selection, roster:Recipient[]) {
  const users=new Set(selection.selectedUsers);
  const courses=new Set(selection.courseIds);
  const seen=new Set<string>();
  return roster.flatMap(person=>{
    if(!person.activeAccount || !person.enrolled || person.classId!==selection.classId ||
      !courses.has(person.courseId) || !users.has(person.userId))return [];
    if(seen.has(person.userId))throw new Error('Ambiguous enrollment');
    seen.add(person.userId);
    const versions=new Map<string,number>();
    if(selection.kind==='grades'){
      for(const p of person.publications){
        if(!p.assigned || !p.verified || p.notified ||
          (selection.activityId && selection.activityId!==p.activityId))continue;
        if(!p.gradeId || !Number.isSafeInteger(p.version) || p.version<1 ||
          (versions.has(p.gradeId) && versions.get(p.gradeId)!==p.version))
          throw new Error('Invalid publication');
        versions.set(p.gradeId,p.version);
      }
      if(!versions.size)return [];
    }
    const gradeVersions=Array.from(versions,([gradeId,version])=>({gradeId,version}))
      .sort((a,b)=>a.gradeId.localeCompare(b.gradeId));
    return [{userId:person.userId,enrollmentId:person.enrollmentId,courseId:person.courseId,gradeVersions}];
  }).sort((a,b)=>a.userId.localeCompare(b.userId));
}

export function noticeChannels(includePush:boolean,device:{active:boolean;pushEnabled:boolean;hasToken:boolean}){
  return {inbox:true,push:includePush && device.active && device.pushEnabled && device.hasToken};
}

export function gradeNotice(subject:string){
  const name=subject.trim();
  if(!name)throw new Error('Missing subject');
  return {title:'Nuevas calificaciones disponibles',
    message:'Tienes nuevas calificaciones en '+name+'. Abre Notika para consultarlas.'};
}

export function inboxAccess(actor:{userId:string;active:boolean;channel:string;student:boolean},
  notice:{userId:string;delivered:boolean;kind:Selection['kind']},currentEnrollment:boolean){
  const visible=actor.active && actor.student && actor.channel==='mobile' &&
    actor.userId===notice.userId && notice.delivered;
  return {visible,openGrades:visible && currentEnrollment && notice.kind==='grades'};
}

type Plan={
  classId:string;periodId:string;kind:Selection['kind'];title:string;message:string;
  subject:string;includePush:boolean;targets:ReturnType<typeof noticeTargets>;
};
function snapshot(plan:Plan){
  return JSON.stringify([plan.classId,plan.periodId,plan.kind,plan.title,plan.message,plan.includePush,
    plan.targets.map(t=>[t.userId,t.enrollmentId,t.courseId,t.gradeVersions.map(v=>[v.gradeId,v.version])])]);
}

type Actor={role:string;channel:string;active:boolean};
export function canReviewDispatches(actor:Actor){
  return actor.active && actor.channel==='web' && actor.role==='owner';
}

export function checkNotice(actor:Actor,confirmed:boolean,
  reviewed:Plan,current:Plan){
  if(!canReviewDispatches(actor))return 'denied';
  if(!confirmed)return 'preview';
  if(!current.targets.length || !current.title.trim() || !current.message.trim() ||
    snapshot(reviewed)!==snapshot(current))return 'review';
  if(current.kind==='grades'){
    if(!current.subject.trim() || current.targets.some(t=>!t.gradeVersions.length))return 'review';
    const fixed=gradeNotice(current.subject);
    if(current.title!==fixed.title || current.message!==fixed.message)return 'review';
  }else if(current.kind!=='announcement' || current.targets.some(t=>t.gradeVersions.length))return 'review';
  return 'ready';
}

// Look up the prior request by owner and request ID after authenticating the owner.
export function retryNotice(reviewed:Plan,prior:Plan){
  return snapshot(reviewed)===snapshot(prior)?'reuse':'conflict';
}
