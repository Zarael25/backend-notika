import { ServiceUnavailableException } from '@nestjs/common';
import { GoogleAccessError } from './courses';

export type StateEvent={state:string;stateTimestamp:string};
export type Submission={
  id:string; userId:string; courseWorkId:string; state:string; late:boolean;
  assignedGrade?:number; attached:boolean; history:StateEvent[];
};

export async function loadSubmissions(token:string,course:string,work:string) {
  const params=new URLSearchParams({pageSize:'100',
    fields:'nextPageToken,studentSubmissions(id,userId,courseWorkId,state,late,assignedGrade,submissionHistory(stateHistory(state,stateTimestamp)),assignmentSubmission(attachments(driveFile(id),link(url),youTubeVideo(id),form(formUrl))))'});
  const seen=new Set<string>();
  const rows:Submission[]=[];
  const signal=AbortSignal.timeout(22000);
  for (;;) {
    const response=await fetch('https://classroom.googleapis.com/v1/courses/'+encodeURIComponent(course)+
      '/courseWork/'+encodeURIComponent(work)+'/studentSubmissions?'+params,{
        signal,headers:{Authorization:'Bearer '+token},redirect:'error',cache:'no-store'
      });
    if (!response.ok) throw new GoogleAccessError(response.status);
    const page=await response.json();
    if (page.studentSubmissions!==undefined && !Array.isArray(page.studentSubmissions)) throw new ServiceUnavailableException();
    for (const row of page.studentSubmissions ?? []) {
      if (!row.id || !row.userId || row.courseWorkId!==work || typeof row.state!=='string')
        throw new ServiceUnavailableException();
      const history:StateEvent[]=(row.submissionHistory ?? []).flatMap((e:{stateHistory?:StateEvent})=>
        e.stateHistory ? [{state:e.stateHistory.state,stateTimestamp:e.stateHistory.stateTimestamp}] : []);
      rows.push({id:row.id,userId:row.userId,courseWorkId:work,state:row.state,late:row.late===true,
        assignedGrade:row.assignedGrade,attached:!!row.assignmentSubmission?.attachments?.length,history});
    }
    const next=page.nextPageToken;
    if (next===undefined || next==='') return rows;
    if (typeof next!=='string' || seen.has(next)) throw new ServiceUnavailableException();
    seen.add(next);
    params.set('pageToken',next);
  }
}
