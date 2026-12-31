import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createApp } from '../dist/main.js';
import { registerModels } from '../dist/database/models.js';
import { StudentsService } from '../dist/modules/students/students.service.js';

const id='1'.repeat(24),studentId='2'.repeat(24);
const input={displayName:' Vega Ana ',identityNumber:' 00123-X ',hasSingleSurname:true};
const actor=(channel='web',systemRole='owner')=>({
  authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}}),
});

function sandbox(t) {
  const connection=mongoose.createConnection();
  t.after(()=>connection.destroy());
  const models=registerModels(connection);
  const events=[],users=[],members=[];
  const db={models,transaction:work=>work({})};
  const query=value=>({session:async()=>value,select(){return this;}});
  models.institutions.exists=()=>query(true);
  models.users.exists=()=>query(false);
  models.memberships.exists=()=>query(true);
  models.users.findOne=()=>query(users[0]);
  for (const [model,store] of [[models.users,users],[models.memberships,members],[models.auditEvents,events]]) {
    model.prototype.save=async function({session}={}) {
      if (this.status!=='denied') assert.ok(session);
      await this.validate();
      if (this.isNew) store.push(this);
      this.isNew=false;
      this.$clearModifiedPaths();
    };
  }
  return {db,users,events,members};
}

test('student HTTP routes enforce owner scope, client header, fields and revisions',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl(),root=url+'/api/v1/institutions/'+id+'/students';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  assert.equal((await send()).status,401);
  assert.equal((await send('POST','',input,{cookie:'notika_web=test'})).status,403);
  assert.equal((await send('GET','/bad')).status,400);
  const service=app.get(StudentsService);
  const {db,events,users,members}=sandbox(t);
  service.db=db;
  for (const auth of [actor('web','assistant'),actor('mobile',null)]) {
    service.auth=auth;
    for (const args of [[],['GET','/'+studentId],['POST','/check',{identityNumber:'00123-X'}],['POST','',input],['PATCH','/'+studentId,{revision:1,...input}],
      ['PATCH','/'+studentId+'/status',{revision:1,active:false}],
      ['PUT','/'+studentId+'/password',{revision:1,password:'replacement-password'}]])
      assert.equal((await send(...args)).status,403);
  }
  assert.equal(events.filter(e=>e.status==='denied').length,14);
  service.auth=actor();
  for (const change of [{identityNumber:123},{identityNumber:' '},{displayName:''},{active:'false'},
    {hasSingleSurname:null},{password:'bad'},{studentCode:'EST-1'},{email:'bad'},{mobilePhone:'abc'}])
    assert.equal((await send('POST','',{...input,...change})).status,400);
  assert.equal((await send('POST','/check',{identityNumber:' '})).status,400);
  assert.equal((await send('POST','/check',{identityNumber:'00123-X'})).status,200);
  const response=await send('POST','',{...input,active:false,email:'ana@example.com'});
  assert.equal(response.status,201);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const saved=await response.json();
  assert.equal(saved.identityNumber,'00123-X');
  assert.equal(saved.displayName,'Vega Ana');
  assert.match(saved.studentCode,/^EST-[0-9]+$/);
  assert.equal(members.length,1);
  assert.equal(String(members[0].userId),saved.id);
  const path='/'+saved.id;
  for (const change of [{revision:0},{revision:1},{revision:1,displayName:null},{revision:1,email:null},
    {revision:1,active:true},{revision:1,studentCode:'EST-2'},{displayName:'Nueva'}])
    assert.equal((await send('PATCH',path,change)).status,400);
  const hash=users[0].passwordHash;
  assert.match(hash,/^scrypt-v1:/);
  assert.ok(!JSON.stringify(saved).includes(hash));
  const patch=await send('PATCH',path,{revision:1,identityNumber:'00234',hasSingleSurname:false,email:''});
  assert.equal(patch.status,200);
  const {email,...original}=saved;
  assert.deepEqual(await patch.json(),{...original,identityNumber:'00234',hasSingleSurname:false,revision:2});
  assert.equal(users[0].passwordHash,hash);
  assert.equal((await send('PUT',path+'/password',{revision:2,password:'short'})).status,400);
  assert.equal((await send('PATCH',path+'/status',{revision:2,active:'true'})).status,400);
  assert.equal((await send('PATCH',path+'/status',{revision:2,active:true})).status,200);
  assert.equal((await send('PATCH',path+'/status',{revision:2,active:false})).status,409);
  const reset=await send('PUT',path+'/password',{revision:3,password:'replacement-password'});
  assert.equal(reset.status,200);
  assert.doesNotMatch(await reset.text(),/password|identityNumber|scrypt|email/);
  assert.notEqual(users[0].passwordHash,hash);
  assert.equal((await send('PATCH',path,{revision:1,displayName:'Otro'})).status,409);
  assert.doesNotMatch(JSON.stringify(events),/Vega|00123|example.com|replacement-password|scrypt/);
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const route='/api/v1/institutions/{id}/students';
  assert.ok(spec.paths[route].get && spec.paths[route].post);
  assert.ok(spec.paths[route+'/{studentId}'].get && spec.paths[route+'/{studentId}'].patch);
});

test('unique code collision retries the transaction but a concurrent duplicate identity returns 409',async t=>{
  const {db,users,members}=sandbox(t);
  const service=new StudentsService(db,actor());
  const save=db.models.users.prototype.save;
  const taken=new Set();
  let collision=true;
  db.models.users.prototype.save=async function(options){
    if (collision) {
      collision=false;
      throw {code:11000,keyPattern:{studentCode:1}};
    }
    if (taken.has(this.identityNumber)) throw {code:11000,keyPattern:{identityNumber:1}};
    taken.add(this.identityNumber);
    return save.call(this,options);
  };
  const results=await Promise.allSettled([service.create('',id,input),service.create('',id,input)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.status,409);
  assert.equal(users.length,1);
  assert.equal(members.length,1);
});

test('Classroom status is separate from access, unlink requires owner, matching ID and confirmation',async t=>{
  const {db,users,events}=sandbox(t);
  const service=new StudentsService(db,actor());
  const created=await service.create('',id,{...input,active:false});
  const path={id,studentId:created.id};
  assert.equal(created.classroomLinked,false);
  users[0].classroomUserId='google-test';
  const query=value=>({select(){return this},session:async()=>value});
  db.models.memberships.find=()=>query([{userId:users[0]._id}]);
  db.models.users.find=()=>query(users);
  const [summary]=await service.list('',id);
  assert.equal(summary.classroomLinked,true);
  assert.equal(summary.active,false);
  assert.ok(!('classroomUserId' in summary));
  assert.equal((await service.detail('',path)).classroomUserId,'google-test');
  const valid={revision:1,confirmed:true,classroomUserId:'google-test'};
  for(const auth of [actor('web','assistant'),actor('mobile',null)])
    await assert.rejects(new StudentsService(db,auth).unlinkClassroom('',path,valid),{status:403});
  for(const change of [{confirmed:false},{revision:2},{classroomUserId:'other'}])
    await assert.rejects(service.unlinkClassroom('',path,{...valid,...change}),{status:409});
  const saved=await service.unlinkClassroom('',path,valid);
  assert.deepEqual(saved,{...summary,classroomLinked:false,revision:2});
  assert.equal(events.at(-1).action,'student.unlinkClassroom');
  assert.equal((await service.detail('',path)).classroomUserId,undefined);
  await assert.rejects(service.unlinkClassroom('',path,valid),{status:409});
});
