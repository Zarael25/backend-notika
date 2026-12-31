import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';

const required = ['courses','rosters','coursework.students','topics'].map(
  name => 'https://www.googleapis.com/auth/classroom.' + name + '.readonly');

export function config() {
  const { GOOGLE_CLIENT_ID: client_id, GOOGLE_CLIENT_SECRET: client_secret,
    GOOGLE_REDIRECT_URI: redirect_uri, GOOGLE_TEACHER_EMAIL: email,
    GOOGLE_TOKEN_KEY: key, GOOGLE_CLASSROOM_SCOPES: scopes } = process.env;
  if (!client_id || !client_secret || !email || !key || !/^[a-f0-9]{64}$/.test(key) ||
      redirect_uri !== 'http://127.0.0.1:4000/api/v1/classroom/oauth/callback' ||
      !scopes || scopes.split(' ').length !== required.length ||
      !required.every(scope => scopes.split(' ').includes(scope))) throw new ServiceUnavailableException();
  return { client_id, client_secret, redirect_uri, email, key: Buffer.from(key,'hex'), scopes };
}

export class TokenStore {
  constructor(private file = '.env.classroom') {}
  async read() {
    const { key, email, client_id } = config();
    const data = await readFile(this.file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!data) return;
    const cipher = createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
    cipher.setAAD(Buffer.from(client_id + ':' + email));
    cipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString();
  }
  async save(token:string) {
    const { key, email, client_id } = config();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(client_id + ':' + email));
    const body = Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
    await writeFile(this.file+'.tmp',Buffer.concat([iv,cipher.getAuthTag(),body]),{mode:0o600});
    await rename(this.file+'.tmp',this.file);
  }
  clear() { return unlink(this.file); }
}

export class Google {
  private async post(path:string, fields:Record<string,string>) {
    return fetch('https://oauth2.googleapis.com/'+path,{
      method:'POST',body:new URLSearchParams(fields),redirect:'error',signal:AbortSignal.timeout(6000)
    });
  }
  async tokens(grant:Record<string,string>) {
    const {client_id,client_secret} = config();
    const response = await this.post('token',{client_id,client_secret,...grant});
    const data = await response.json();
    if (response.status === 400 && data.error === 'invalid_grant') return null;
    if (!response.ok || typeof data.access_token !== 'string' || !data.access_token)
      throw new ServiceUnavailableException();
    return data as {access_token:string; refresh_token?:string; scope?:string; expires_in:number};
  }
  async teacher(token:string,scope?:string) {
    // Google can return the historical read-only name for coursework and grades.
    const granted = new Set(scope?.split(/\s+/));
    if (granted.has('https://www.googleapis.com/auth/classroom.student-submissions.students.readonly'))
      granted.add('https://www.googleapis.com/auth/classroom.coursework.students.readonly');
    const missing = required.findIndex(item => !granted.has(item));
    if (missing >= 0) return ['missingCourses','missingRoster','missingWork','missingTopics'][missing];
    const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo',{
      headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new ServiceUnavailableException();
    const profile = await response.json();
    if (profile.email_verified !== true) return 'unverified';
    return typeof profile.email === 'string' && profile.email.toLowerCase() === config().email.toLowerCase()
      ? 'verified' : 'denied';
  }
  async revoke(token:string) {
    const response = await this.post('revoke',{token});
    if (!response.ok && !(response.status === 400 && (await response.json()).error === 'invalid_token'))
      throw new ServiceUnavailableException();
  }
}
