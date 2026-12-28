import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { AuthService } from '../dist/modules/auth/auth.service.js';
import { StudentsService } from '../dist/modules/students/students.service.js';

// Keep auth reads, session rotation and audit writes inside the reversible test.
mongoose.set('transactionAsyncLocalStorage',true);
const oid=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
await withDev(async connection=>{
  const models=connection.models;
  const indexes=await models.users.listIndexes();
  for (const field of ['studentCode','identityNumber'])
    assert.ok(indexes.some(i=>i.unique && i.key[field]===1 && Object.keys(i.key).length===1));
  const id=String(oid()),other=String(oid()),actor=oid(),identityNumber='00'+String(oid()).slice(-8)+'-X';
  const auth={authenticate:async()=>({user:{_id:actor,session:{channel:'web'}},scope:{systemRole:'owner'}})};
  await assert.rejects(connection.transaction(async session=>{
    const service=new StudentsService({models,transaction:work=>work(session)},auth);
    for (const _id of [id,other]) {
      await new models.institutions({_id,name:'Escuela ficticia '+_id,active:true,
        settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false}}).save({session});
    }
    const input={identityNumber,displayName:'Vega Ana',hasSingleSurname:true,
      email:'ana@example.com',mobilePhone:'70000001',active:false};
    assert.deepEqual(await service.check('owner',id,identityNumber),{taken:false});
    const created=await service.create('owner',id,input);
    assert.deepEqual(await service.check('owner',id,' '+identityNumber+' '),{taken:true,studentId:created.id});
    assert.deepEqual(await service.check('owner',other,identityNumber),{taken:true});
    const path={id,studentId:created.id};
    assert.deepEqual(await service.detail('owner',path),created);
    await assert.rejects(service.create('owner',other,input),{status:409});
    await assert.rejects(service.detail('owner',{...path,id:other}),{status:404});
    await assert.rejects(service.edit('owner',{...path,id:other},{revision:1,displayName:'Otro'}),{status:404});
    const list=await service.list('owner',id);
    assert.equal(list.length,1);
    assert.equal(list[0].studentCode,created.studentCode);
    assert.equal(list[0].active,false);
    assert.doesNotMatch(JSON.stringify(list),/identityNumber|email|mobilePhone/);
    const changed=await service.edit('owner',path,{revision:1,email:'',displayName:'Vega Ana María'});
    assert.equal(changed.revision,2);
    assert.equal(changed.email,undefined);
    assert.equal(changed.mobilePhone,input.mobilePhone);
    assert.equal(changed.studentCode,created.studentCode);
    assert.deepEqual(await service.detail('owner',path),changed);
    await assert.rejects(service.edit('owner',path,{revision:1,identityNumber:'TEST'}),{status:409});
    const mobile=new AuthService({models});
    const login=password=>mobile.login('mobile',identityNumber,password);
    const membership=await models.memberships.findOne({userId:created.id}).session(session);
    const enrollment=await new models.enrollments({courseId:oid(),studentMembershipId:membership._id,
      status:'active'}).save({session});
    const seat=await new models.classEnrollments({institutionId:id,academicYear:2026,classId:oid(),
      enrollmentId:enrollment._id,studentMembershipId:membership._id,status:'active',startsAt:new Date()}).save({session});
    const [grade]=await models.grades.insertMany([{assessmentId:oid(),classEnrollmentId:seat._id,assignmentStatus:'assigned',
      revision:1,published:{score:25,result:'graded',version:1,revision:1,syncAttemptId:oid(),publishedAt:new Date()}}],{session});
    await assert.rejects(login(identityNumber),{status:401});
    const toggle=(active,revision)=>service.status('owner',path,{active,revision});
    await toggle(true,2);
    const first=await login(identityNumber);
    await mobile.me('Bearer '+first.accessToken);
    await toggle(false,3);
    await assert.rejects(mobile.me('Bearer '+first.accessToken),{status:401});
    await assert.rejects(login(identityNumber),{status:401});
    await toggle(true,4);
    await assert.rejects(mobile.refresh(first.refreshToken),{status:401});
    await assert.rejects(mobile.me('Bearer '+first.accessToken),{status:401});
    const second=await login(identityNumber);
    const replacement=String(oid());
    await service.password('owner',path,5,replacement);
    await assert.rejects(mobile.me('Bearer '+second.accessToken),{status:401});
    await assert.rejects(mobile.refresh(second.refreshToken),{status:401});
    await assert.rejects(login(identityNumber),{status:401});
    await login(replacement);
    await toggle(false,6);
    await toggle(true,7);
    await login(replacement);
    for (const doc of [membership,enrollment,seat,grade])
      assert.deepEqual((await doc.constructor.findById(doc._id).session(session)).toObject(),doc.toObject());
    const events=await models.auditEvents.find({institutionId:id}).session(session);
    assert.equal(events.length,13);
    assert.ok(!JSON.stringify(events).includes(identityNumber) && !JSON.stringify(events).includes(replacement));
    assert.doesNotMatch(JSON.stringify(events),/Vega|TEST-|example.com|70000001/);
    throw rollback;
  }),error=>error===rollback);
  assert.equal(await models.users.countDocuments({identityNumber}),0);
  assert.equal(await models.memberships.countDocuments({institutionId:id}),0);
  assert.equal(await models.auditEvents.countDocuments({institutionId:id}),0);
  console.log('Estudiantes: altas, edición, aislamiento, acceso, revocación, notas, auditoría y reversión correctos.');
});
