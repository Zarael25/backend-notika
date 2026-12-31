import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { AccessService } from '../dist/modules/access/access.service.js';
import { ClassesService } from '../dist/modules/classes/classes.service.js';

// Keep access checks (including denied events) in the same disposable transaction.
mongoose.set('transactionAsyncLocalStorage',true);
const oid=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
await withDev(async connection=>{
  const m=connection.models;
  const institutionId=oid(), owner=oid(), assistant=oid(), academicYear=2026;
  const school=String(institutionId);
  const scope={institutionId,academicYear};
  const auth={authenticate:async role=>({user:{_id:role==='owner'?owner:assistant,session:{channel:'web'}},
    scope:{systemRole:role}})};
  await assert.rejects(connection.transaction(async session=>{
    const db={models:m,transaction:work=>work(session)};
    const access=new AccessService(db,auth);
    const directory=new ClassesService(db,auth);
    await new m.institutions({_id:institutionId,name:'Prueba temporal',active:true,
      settings:{timeZone:'America/La_Paz',activeAcademicYear:academicYear,reviewTime:'20:00',automationEnabled:false}}).save({session});
    await m.periods.insertMany([1,2,3].map(ordinal=>({...scope,ordinal,isCurrent:ordinal===1})),{session,ordered:true});
    await new m.users({_id:assistant,username:'test-'+assistant,systemRole:'assistant',active:true,
      preferences:{theme:'system'},profile:{displayName:'Asistente de prueba'}}).save({session});
    const member=await new m.memberships({institutionId,userId:assistant,roles:['assistant'],active:true}).save({session});
    const teacher=await new m.teachers({institutionId,displayName:'Docente de prueba'}).save({session});
    const subject=await new m.subjects({institutionId,name:'Materia temporal'}).save({session});
    const course=await new m.courses({...scope,grade:3,section:'A',level:'secondary',shift:'morning'}).save({session});
    const group=await directory.create('owner',school,academicYear,{subjectId:subject.id,teacherId:teacher.id,
      courseIds:[course.id]});
    const change={practice:36,exam:44,revision:0,confirmed:true};
    const original=await m.classes.findById(group.id).session(session);
    assert.equal((await directory.limits('owner',school,academicYear)).practice,40);
    await assert.rejects(directory.limits('assistant',school,academicYear,change),{status:403});
    await directory.limits('owner',school,academicYear,change);
    await assert.rejects(directory.limits('owner',school,academicYear,change),{status:409});
    const updated=await m.classes.findById(group.id).session(session);
    assert.deepEqual(updated.gradingTerms.flatMap(t=>t.categories.map(c=>String(c.categoryId))),
      original.gradingTerms.flatMap(t=>t.categories.map(c=>String(c.categoryId))));
    const second=await new m.subjects({institutionId,name:'Otra materia temporal'}).save({session});
    const inherited=await directory.create('owner',school,academicYear,{subjectId:second.id,teacherId:teacher.id,courseIds:[course.id]});
    const newer=await m.classes.findById(inherited.id).session(session);
    for (const entry of [updated,newer]) {
      assert.equal(entry.gradingTerms.length,3);
      for (const term of entry.gradingTerms) assert.deepEqual(term.categories.map(c=>c.maxPoints),[36,44]);
    }
    await m.periods.insertMany([1,2,3].map(ordinal=>({...scope,academicYear:2027,ordinal,isCurrent:ordinal===1})),{session,ordered:true});
    assert.equal((await directory.limits('owner',school,2027)).practice,40);
    const read=()=>directory.roster('assistant',{id:school,year:String(academicYear),classId:group.id,courseId:course.id});
    const check=action=>access.authorize('assistant',group.id,action);
    const grant=permissions=>access.setGrant('owner',group.id,member.id,permissions);
    await assert.rejects(read(),{status:404});
    await grant(['compareGrades']);
    await check('compareGrades');
    assert.equal((await read()).enrolledOnly,true);
    await assert.rejects(check('prepareAdjustments'),{status:403});
    await assert.rejects(check('approveGrades'),{status:403});
    await assert.rejects(check('sendNotifications'),{status:403});
    await assert.rejects(access.recent('assistant'),{status:403});
    await grant([]);
    await assert.rejects(check('compareGrades'),{status:403});
    await assert.rejects(read(),{status:404});
    const reader=new AccessService({models:{auditEvents:{
      find:filter=>m.auditEvents.find({...filter,institutionId}).session(session),
    }}},auth);
    const events=await reader.recent('owner');
    assert.equal(events.find(e=>e.action==='class.create' && String(e.classId)===group.id).academicAfter.terms[2].practice,40);
    assert.equal(events.filter(e=>e.action==='class.roster' && e.status==='denied').length,2);
    assert.ok(events.some(e=>e.action==='revokeGrant' && e.status==='success'));
    assert.ok(events.some(e=>e.action==='access.approveGrades' && e.status==='denied'));
    throw rollback;
  }),e=>{if(e!==rollback) throw e;return true;});
  for (const name of ['memberships','teachers','courses','classes','periods','subjects','auditEvents'])
    assert.equal(await m[name].countDocuments({institutionId}),0);
  assert.equal(await m.users.countDocuments({_id:assistant}),0);
  assert.equal(await m.institutions.countDocuments({_id:institutionId}),0);
  assert.equal(await m.auditEvents.countDocuments({actorUserId:{$in:[owner,assistant]}}),0);
  console.log('M07 annual limits, grant, revocation, audit projection and rollback verified.');
},{prepareTeachers:true}).catch(e=>{
  console.error(e.name,e.code,e.status,e.path,e.stack?.split('\n').filter(s=>s.includes('test-m07-dev')));
  process.exitCode=1;
});
