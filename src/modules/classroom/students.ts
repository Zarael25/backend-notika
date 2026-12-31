import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { GoogleAccessError } from './courses';

export type GoogleStudent = { userId:string; name:string };
export type LocalStudent = { studentCode:string; displayName:string; courseId:string; prefix?:string; classroomUserId?:string };
export type Pair = { userId:string; studentCode:string };

export async function classroomStudents(token:string, courseId:string) {
  const params = new URLSearchParams({pageSize:'100',fields:'nextPageToken,students(userId,profile(name(fullName)))'});
  const rows = new Map<string,GoogleStudent>();
  const seen = new Set<string>();
  const signal = AbortSignal.timeout(22000);
  do {
    const response = await fetch('https://classroom.googleapis.com/v1/courses/'+encodeURIComponent(courseId)+'/students?'+params,{
      headers:{Authorization:'Bearer '+token},signal,redirect:'error',cache:'no-store'
    });
    if (!response.ok) throw new GoogleAccessError(response.status);
    const page = await response.json();
    if (page.students !== undefined && !Array.isArray(page.students)) throw new ServiceUnavailableException();
    for (const student of page.students ?? []) {
      const userId = student.userId, name = student.profile?.name?.fullName;
      if (typeof userId !== 'string' || !userId || typeof name !== 'string' || !name.trim() ||
          (rows.has(userId) && rows.get(userId)?.name !== name)) throw new ServiceUnavailableException();
      rows.set(userId,{userId,name});
    }
    const next = page.nextPageToken;
    if (next === undefined || next === '') return [...rows.values()];
    if (typeof next !== 'string' || seen.has(next)) throw new ServiceUnavailableException();
    seen.add(next);
    params.set('pageToken',next);
  } while (true);
}

// Compare complete names in either order. Preserve ñ as a separate letter.
function key(value:string) {
  return value.toLowerCase().normalize('NFD').replace(/n\u0303/g,'ñ').replace(/\p{M}/gu,'')
    .match(/[\p{L}\p{N}]+/gu)?.sort().join(' ') ?? '';
}

export function compareRoster(remote:GoogleStudent[], local:LocalStudent[], reserved:Set<string>) {
  const linked = new Map(local.filter(s=>s.classroomUserId).map(s=>[s.classroomUserId,s]));
  if (linked.size !== local.filter(s=>s.classroomUserId).length ||
      new Set(local.map(s=>s.studentCode)).size !== local.length) throw new ConflictException();
  const names = remote.map(row=>{
    const prefix = row.name.trim().match(/^([1-6][A-Z]{1,4}\s+SM)\s+/i)?.[0];
    return {row,prefix:prefix?.trim().replace(/\s+/g,' ').toUpperCase(),
      name:key(prefix ? row.name.trim().slice(prefix.length) : row.name)};
  });
  const students = names.map(({row,prefix,name})=>{
    const existing = linked.get(row.userId);
    if (existing) return {...row,status:'linked',studentCode:existing.studentCode};
    if (reserved.has(row.userId)) return {...row,status:'blocked',studentCode:''};
    const matches = local.filter(s=>key(s.displayName)===name);
    const ambiguous = !name || matches.length>1 || names.filter(s=>s.name===name).length>1;
    const candidate = !ambiguous && matches.length===1 && !matches[0].classroomUserId &&
      (!prefix || matches[0].prefix===prefix) ? matches[0] : undefined;
    return {...row,status:candidate?'suggested':ambiguous?'ambiguous':'pending',studentCode:candidate?.studentCode ?? ''};
  });
  return {students,local:local.map(({classroomUserId,...s})=>({...s,linked:!!classroomUserId}))};
}

export function checkPairs(view:ReturnType<typeof compareRoster>, pairs:Pair[]) {
  if (!pairs.length || new Set(pairs.map(p=>p.userId)).size!==pairs.length ||
      new Set(pairs.map(p=>p.studentCode)).size!==pairs.length) throw new ConflictException();
  for (const pair of pairs) {
    const remote=view.students.find(s=>s.userId===pair.userId);
    if (!remote || ['linked','blocked'].includes(remote.status) ||
        !view.local.some(s=>!s.linked && s.studentCode===pair.studentCode)) throw new ConflictException();
  }
}
