import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { createApp } from '../dist/main.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { hashPassword } from '../dist/modules/auth/password.js';
import { batch, withDev } from './dev-data.mjs';

mongoose.set('transactionAsyncLocalStorage', true);
const rollback = new Error('intentional rollback');
const secret = () => randomBytes(24).toString('hex');
let step = 'initialization';

async function runHttp(url, data, passwords) {
  let requests = 0;
  async function call(method, path, status, headers = {}, body) {
    step = method + ' ' + path.split('?')[0].replace(/\/students\/[^/]+/, '/students/:code') + ' expected ' + status;
    const response = await fetch(url + '/api/v1/' + path, {
      method, headers: { 'Content-Type': 'application/json', ...headers },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    step += ' received ' + response.status;
    assert.equal(response.status, status);
    requests++;
    const json = status === 204 ? null : await response.json();
    if (status >= 400) assert.deepEqual(Object.keys(json).sort(), ['code','message','statusCode']);
    return { json, headers: response.headers };
  }
  const get = (path, headers, expected=200) => call('GET',path,expected,headers);
  const web = { 'X-Notika-Client':'web', Origin:'http://127.0.0.1:3000' };
  async function signIn(username, role) {
    const { json, headers } = await call('POST','auth/web/login',200,web,{username,password:passwords[username]});
    assert.deepEqual(Object.keys(json).sort(), ['channel','expiresAt']);
    const cookie = headers.get('set-cookie');
    assert.ok(cookie?.includes('HttpOnly') && cookie.includes('SameSite=Strict'));
    const account = { ...web, Cookie:cookie.split(';')[0] };
    assert.equal((await get('auth/me',account)).json.systemRole,role);
    return account;
  }
  await get('health');
  await get('auth/me',{},401);
  await call('POST','auth/web/login',403,{}, {username:'demo-admin',password:secret()});
  const owner = await signIn('demo-admin','owner');
  const assistant = await signIn('demo-assistant','assistant');
  await get('academic/context',owner,403);
  await get('access/audit',assistant,403);
  const group = data.classes[0];
  const check = (action,expected) => call('POST','access/check',expected,assistant,{classId:String(group._id),action});
  await check('compareGrades',200);
  await check('sendNotifications',403);
  const grant = 'access/classes/'+group._id+'/grants/'+group.grants[0].membershipId;
  await call('PUT',grant,403,assistant,{permissions:[]});
  await call('PUT',grant,204,owner,{permissions:[]});
  await check('compareGrades',403);
  const student = data.users.find(u => u.studentCode === 'EST-000103');
  const reset = 'auth/students/'+student.studentCode+'/password';
  const password = secret();
  await call('PUT',reset,403,assistant,{password});
  await call('PUT',reset,204,owner,{password});
  const login = await call('POST','auth/mobile/login',200,{}, {identityNumber:student.identityNumber,password});
  const bearer = token => ({Authorization:'Bearer '+token});
  const initial = bearer(login.json.accessToken);
  const refreshed = await call('POST','auth/mobile/refresh',200,{}, {refreshToken:login.json.refreshToken});
  await get('auth/me',initial,401);
  const mobile = bearer(refreshed.json.accessToken);
  const context = (await get('academic/context',mobile)).json;
  const seat = context.enrollments[0].classes[0].classEnrollmentId;
  const path = 'grades?classEnrollmentId='+seat;
  await get('grades',mobile,400);
  await get(path,owner,403);
  await get('grades?classEnrollmentId='+data.classEnrollments[0]._id,mobile,403);
  const grades = await get(path,mobile);
  assert.equal(grades.headers.get('cache-control'),'no-store');
  const [practice,exam] = grades.json.categories;
  assert.equal(practice.activities.find(a=>a.code==='P2').score,30);
  assert.equal(practice.average,30);
  assert.ok(!('average' in exam) && !('subtotal' in grades.json));
  assert.ok((await get('access/audit',owner)).json.some(e=>e.action==='revokeGrant'));
  for (const headers of [mobile,assistant,owner]) {
    await call('POST','auth/logout',204,headers);
    await get('auth/me',headers,401);
  }
  return requests;
}

await withDev(async (connection,data)=>{
  const app = await createApp();
  app.useLogger(false);
  const db = app.get(DatabaseService);
  const snapshot = async () => ({
    users: await connection.db.collection('users').find({fixtureBatch:batch}).sort({_id:1}).toArray(),
    group: await connection.db.collection('classes').findOne({_id:data.classes[0]._id,fixtureBatch:batch}),
  });
  const before = await snapshot();
  assert.equal(before.users.length,data.users.length);
  assert.ok(before.group);
  const passwords = { 'demo-admin':secret(), 'demo-assistant':secret() };
  const hashes = await Promise.all(Object.values(passwords).map(p=>hashPassword(p)));
  let count = 0;
  try {
    await assert.rejects(connection.transaction(async session=>{
      // Carry the development transaction across the local HTTP boundary.
      const inTransaction = AsyncLocalStorage.snapshot();
      db.models = connection.models;
      db.transaction = work => work(session);
      app.use((_req,res,next)=>inTransaction(()=>{
        if (!session.inTransaction() || mongoose.transactionAsyncLocalStorage.getStore()?.session !== session)
          return res.sendStatus(503);
        next();
      }));
      for (const [i,username] of Object.keys(passwords).entries()) {
        const updated = await db.models.users.updateOne({username,fixtureBatch:batch},{$set:{passwordHash:hashes[i]}});
        assert.equal(updated.matchedCount,1);
      }
      await app.listen(0,'127.0.0.1');
      count = await runHttp(await app.getUrl(),data,passwords);
      throw rollback;
    }),e=>e===rollback);
  } finally {
    await app.close();
    assert.deepEqual(await snapshot(),before);
  }
  console.log('HTTP checks passed:',count,'· development transaction rolled back');
}).catch(error=>{
  console.error('HTTP review failed',step,error.name,error.code ?? '',
    error.stack?.split('\n').filter(l=>l.includes('test-http-dev.mjs:')).slice(-2));
  process.exitCode=1;
});
