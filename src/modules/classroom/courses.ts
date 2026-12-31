import { ServiceUnavailableException } from '@nestjs/common';

export type GoogleCourse = { id:string; name:string; section?:string; courseState:string };
export class GoogleAccessError extends Error {
  constructor(readonly status:number) { super('Classroom unavailable'); }
}

export async function teacherCourses(token:string) {
  const params = new URLSearchParams({
    teacherId:'me', pageSize:'100', fields:'nextPageToken,courses(id,name,section,courseState)'
  });
  for (const state of ['ACTIVE','ARCHIVED','PROVISIONED','DECLINED','SUSPENDED'])
    params.append('courseStates',state);
  const courses = new Map<string,GoogleCourse>();
  const seen = new Set<string>();
  const signal = AbortSignal.timeout(20000);
  for (;;) {
    const response = await fetch('https://classroom.googleapis.com/v1/courses?'+params,{
      headers:{Authorization:'Bearer '+token},signal,redirect:'error',cache:'no-store'
    });
    if (!response.ok) throw new GoogleAccessError(response.status);
    const page = await response.json();
    if (page.courses !== undefined && !Array.isArray(page.courses)) throw new ServiceUnavailableException();
    for (const {id,name,section,courseState} of page.courses ?? []) {
      if (typeof id !== 'string' || !id || typeof name !== 'string' || !name ||
        typeof courseState !== 'string' || (section != null && typeof section !== 'string'))
        throw new ServiceUnavailableException();
      courses.set(id,{id,name,section,courseState});
    }
    const next = page.nextPageToken;
    if (next === undefined || next === '') return [...courses.values()];
    if (typeof next !== 'string' || seen.has(next)) throw new ServiceUnavailableException();
    seen.add(next);
    params.set('pageToken',next);
  }
}
