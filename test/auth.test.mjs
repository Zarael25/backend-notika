import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { createApp } from '../dist/main.js';
import { hashPassword, matchesPassword } from '../dist/modules/auth/password.js';
import { AuthService } from '../dist/modules/auth/auth.service.js';

test('password verifiers use separate salts and reject incorrect values',async()=>{
  const secret=randomBytes(24).toString('hex');
  const first=await hashPassword(secret);
  assert.notEqual(await hashPassword(secret),first);
  assert(await matchesPassword(secret,first));
  assert(!await matchesPassword(secret+'x',first));
  assert(!await matchesPassword(secret,undefined));
});

test('HTTP rejects invalid login fields and absent bearer tokens',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/auth/';
  const password=randomBytes(20).toString('hex');
  for(const [path,method,body,status] of [
    ['web/login','POST',{username:'user',password:'short'},400],
    ['students/EST-000101/password','PUT',{password:'short'},400],
    ['mobile/login','POST',{identityNumber:'0012',password:''},400],
    ['web/login','POST',{identityNumber:'DEMO-A',password},400],
    ['mobile/login','POST',{identityNumber:'DEMO-A',password,role:'admin'},400],
    ['me','GET',undefined,401],
    ['logout','POST',undefined,401],
    ['students/EST-000101/password','PUT',{password},401],
  ]){
    const res=await fetch(url+path,{method,headers:{'Content-Type':'application/json','X-Notika-Client':'web'},body:JSON.stringify(body)});
    assert.equal(res.status,status);
    assert(!(await res.text()).includes(password));
  }
});

test('mobile login accepts a short initial credential and sends it unchanged for hash verification',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const login=t.mock.method(app.get(AuthService),'login',async()=>({channel:'mobile'}));
  const response=await fetch(await app.getUrl()+'/api/v1/auth/mobile/login',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({identityNumber:'0012-X',password:'0012-X'})});
  assert.equal(response.status,200);
  assert.deepEqual(login.mock.calls[0].arguments,['mobile','0012-X','0012-X']);
});

test('sessions reject disabled membership, expired and replaced tokens',async()=>{
  const token='Bearer '+'a'.repeat(24)+'.'+'b'.repeat(64);
  let query;
  const models={ users:{db:{readyState:1},findOne:q=>{
    query=q;
    return {select:async()=>null};
  }}};
  const auth=new AuthService({models});
  await assert.rejects(auth.me(token),e=>e.getStatus()===401);
  assert(query['session.expiresAt'].$gt instanceof Date);
  assert.equal(query.active,true);
  assert.equal(query['session.tokenHash'].length,64);
  models.users.findOne=()=>({select:async()=>({id:'demo',studentCode:'EST-000001',session:{channel:'mobile'}})});
  models.memberships={find:q=>{assert(q.active);return {limit:async()=>[]}}};
  await assert.rejects(auth.me(token),e=>e.getStatus()===401);
});

test('global web sessions need no institution and reject any changed role', async()=>{
  const header='Cookie '+'1'.repeat(24)+'.'+'a'.repeat(64);
  for (const role of ['owner','assistant']) {
    const user={id:'demo',profile:{displayName:'Demo'},systemRole:role,session:{channel:'web',systemRole:role}};
    const auth=new AuthService({models:{auditEvents:class {async save(){}},users:{db:{readyState:1},findOne:()=>({select:async()=>user})}}});
    assert.deepEqual((await auth.me(header)).roles,[role]);
    if(role==='assistant') await assert.rejects(auth.setStudentPassword(header,'EST-000101','demo'),e=>e.getStatus()===403);
    user.systemRole=role==='owner'?'assistant':'owner';
    await assert.rejects(auth.me(header),e=>e.getStatus()===401);
    delete user.systemRole;
    await assert.rejects(auth.me(header),e=>e.getStatus()===401);
  }
});

test('web login sets only an HttpOnly cookie and enforces the browser boundary',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  const auth=app.get(AuthService);
  const token='1'.repeat(24)+'.'+'a'.repeat(64);
  auth.login=async()=>({accessToken:token,channel:'web',expiresAt:new Date(Date.now()+28800000)});
  auth.logout=async credential=>assert.equal(credential,'Cookie '+token);
  await app.listen(0,'127.0.0.1');
  const base=await app.getUrl()+'/api/v1/auth/';
  const post=(path,headers)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},
    body:JSON.stringify({username:'demo',password:'synthetic-value-for-test'})});
  const headers={'X-Notika-Client':'web',Origin:'http://127.0.0.1:3000'};
  assert.equal((await post('web/login',{})).status,403);
  const denied=await post('web/login',{...headers,Origin:'https://invalid.example'});
  assert.equal(denied.status,403);
  assert.equal(denied.headers.get('access-control-allow-origin'),null);
  const res=await post('web/login',headers);
  assert.equal(res.status,200);
  assert.equal(res.headers.get('access-control-allow-origin'),headers.Origin);
  assert.equal(res.headers.get('access-control-allow-credentials'),'true');
  assert.deepEqual(Object.keys(await res.json()).sort(),['channel','expiresAt']);
  const setCookie=res.headers.get('set-cookie');
  assert.match(setCookie,/HttpOnly/);
  assert.match(setCookie,/SameSite=Strict/);
  const Cookie=setCookie.split(';')[0];
  assert.equal((await post('logout',{Cookie})).status,403);
  const out=await post('logout',{Cookie,...headers});
  assert.equal(out.status,204);
  assert.match(out.headers.get('set-cookie'),/1970/);
});

test('M11.08 · verify the current web owner without replacing the session',async()=>{
  const password=randomBytes(24).toString('hex');
  const passwordHash=await hashPassword(password);
  const users={db:{readyState:1},findOne:q=>({select:async()=>q._id==='owner' && q['session.tokenHash']==='session'?{passwordHash}:null})};
  const auth=new AuthService({models:{users}});
  const identity={user:{_id:'owner',session:{channel:'web'}},tokenHash:'session',scope:{systemRole:'owner'}};
  auth.authenticate=async()=>identity;
  await assert.rejects(auth.confirmOwner('cookie','other',password),{status:403});
  await assert.rejects(auth.confirmOwner('cookie','owner',password+'x'),{status:401});
  assert.ok(await auth.confirmOwner('cookie','owner',password) instanceof Date);
  identity.scope.systemRole='assistant';
  await assert.rejects(auth.confirmOwner('cookie','owner',password),{status:403});
});
