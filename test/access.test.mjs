import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { AccessService } from '../dist/modules/access/access.service.js';
import { actions } from '../dist/modules/access/access.service.js';
import mongoose from 'mongoose';
import { build } from '../fixtures/build.mjs';

function fixture() {
  const data=mongoose.mongo.BSON.EJSON.deserialize(build());
  const group=data.classes[0];
  group.id=String(group._id);
  const member=data.memberships[1];
  const logs=[];
  const db={models:{
    institutions:{exists:async q=>data.institutions[0].active && (!q['settings.activeAcademicYear'] ||
      q['settings.activeAcademicYear']===data.institutions[0].settings.activeAcademicYear)},
    subjects:{exists:async()=>data.subjects[0].active!==false},
    courses:{exists:async()=>data.courses[0].active!==false},
    classes:{findById:async()=>group},
    memberships:{findOne:async q=>member.active && member.institutionId.equals(q.institutionId) ? member:null},
    auditEvents:class {constructor(record){this.entry=record} async save(){logs.push(this.entry)}},
  }};
  const auth={authenticate:async role=>({user:{_id:member.userId,session:{channel:'web'}},scope:{systemRole:role}})};
  const access=new AccessService(db,auth);
  return {group,member,logs,data,check:(action)=>access.authorize('assistant',group.id,action)};
}

test('assistant can only compare or prepare on an active delegated class',async()=>{
  const {check,logs}=fixture();
  for(const action of actions){
    if(['compareGrades','prepareAdjustments'].includes(action)) await check(action);
    else await assert.rejects(check(action),e=>e.getStatus()===403);
  }
  assert.equal(logs.length,actions.length);
  assert.equal(logs.filter(e=>e.status==='success').length,2);
  assert(logs.every(e=>e.action.startsWith('access.') && !('user' in e)));
});

test('grant changes and institution boundaries are checked on every request',async()=>{
  for(const change of [
    f=>f.group.grants.splice(0),
    f=>f.member.active=false,
    f=>f.member.institutionId=new mongoose.Types.ObjectId(),
    f=>f.data.institutions[0].active=false,
    f=>f.data.institutions[0].settings.activeAcademicYear++,
    f=>f.data.subjects[0].active=false,
    f=>f.data.courses[0].active=false,
  ]){
    const f=fixture();
    await f.check('compareGrades');
    change(f);
    await assert.rejects(f.check('compareGrades'),e=>e.getStatus()===403);
    assert.equal(f.logs.at(-1).status,'denied');
  }
});

test('HTTP rejects missing credentials, forged roles and non-delegable permissions',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const base=await app.getUrl()+'/api/v1/access/';
  const classId='00000000000000000000000e';
  const target='classes/'+classId+'/grants/000000000000000000000006';
  for(const [method,path,body,status] of [
    ['GET','audit',undefined,401],
    ['POST','check',{classId,action:'compareGrades'},401],
    ['POST','check',{classId,action:'compareGrades',role:'owner'},400],
    ['PUT',target,{permissions:['approveGrades']},400],
    ['PUT',target,{permissions:[]},401],
  ]){
    const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,status);
  }
});

test('audit is reserved for web owners, including when a mobile role is inconsistent',async()=>{
  const logs=[];
  const db={models:{auditEvents:class {
    constructor(event){this.entry=event;}
    async save(){logs.push(this.entry);}
  }}};
  for (const [channel,systemRole] of [['mobile','owner'],['web','assistant'],['mobile',undefined]]) {
    const auth={authenticate:async()=>({user:{_id:'actor',session:{channel}},scope:{systemRole}})};
    await assert.rejects(new AccessService(db,auth).recent(''),{status:403});
  }
  assert.deepEqual(logs.map(e=>e.actorRole),['owner','assistant','student']);
  assert.ok(logs.every(e=>e.action==='readAudit' && e.status==='denied'));
});
