import { ServiceUnavailableException } from '@nestjs/common';
import { GoogleAccessError } from './courses';

export type Topic = { topicId:string; name:string };
export type Work = {id:string; title:string; topicId?:string; maxPoints?:number; state:string;
  assigneeMode?:string; individualStudentsOptions?:{studentIds?:string[]};
  dueTime?:{hours?:number;minutes?:number;seconds?:number};dueDate?:{year:number;month:number;day:number}; gradingPeriodId?:string; creationTime?:string};

async function pages<T>(course:string,token:string,resource:'topics'|'courseWork',fields:string,signal:AbortSignal) {
  const key=resource==='topics'?'topic':'courseWork';
  const params=new URLSearchParams({pageSize:'100',fields:'nextPageToken,'+key+'('+fields+')'});
  if (resource==='courseWork') params.set('courseWorkStates','PUBLISHED');
  const result:T[]=[];
  const seen=new Set<string>();
  for (;;) {
    const res=await fetch('https://classroom.googleapis.com/v1/courses/'+encodeURIComponent(course)+'/'+resource+'?'+params,
      {headers:{Authorization:'Bearer '+token},signal,redirect:'error',cache:'no-store'});
    if (!res.ok) throw new GoogleAccessError(res.status);
    const data=await res.json();
    if (data[key]!==undefined && !Array.isArray(data[key])) throw new ServiceUnavailableException();
    result.push(...(data[key] ?? []));
    const next=data.nextPageToken;
    if (next===undefined || next==='') return result;
    if (typeof next!=='string' || seen.has(next)) throw new ServiceUnavailableException();
    seen.add(next);
    params.set('pageToken',next);
  }
}

export async function loadWork(token:string,course:string) {
  const signal=AbortSignal.timeout(24000);
  const [topics,works]=await Promise.all([
    pages<Topic>(course,token,'topics','topicId,name',signal),
    pages<Work>(course,token,'courseWork','id,title,topicId,maxPoints,state,assigneeMode,individualStudentsOptions(studentIds),dueDate,dueTime,gradingPeriodId,creationTime',signal)
  ]);
  if (topics.some(t=>!t.topicId || !t.name?.trim()) || works.some(w=>!w.id || !w.title?.trim() || w.state!=='PUBLISHED') ||
      new Set(topics.map(t=>t.topicId)).size!==topics.length || new Set(works.map(w=>w.id)).size!==works.length)
    throw new ServiceUnavailableException();
  return {topics,works};
}

// Classroom supplies a UTC date and time. Midnight is encoded as an empty object.
export function deadline(work:Pick<Work,'dueDate'|'dueTime'>,timeZone:string){
  const d=work.dueDate,t=work.dueTime;
  if(!d)return null;
  const instant=new Date(Date.UTC(d.year,d.month-1,d.day,t?.hours??0,t?.minutes??0,t?.seconds??0));
  if(!Number.isFinite(instant.getTime()) || instant.getUTCFullYear()!==d.year ||
    instant.getUTCMonth()+1!==d.month || instant.getUTCDate()!==d.day)throw new ServiceUnavailableException();
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:t?timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(instant);
  return ['year','month','day'].map(k=>parts.find(p=>p.type===k)?.value).join('-');
}
