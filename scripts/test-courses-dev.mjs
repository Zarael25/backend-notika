import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';

import { AccessService } from '../dist/modules/access/access.service.js';
import { CoursesService } from '../dist/modules/courses/courses.service.js';

await withDev(async (connection, data) => {
  const { courses } = connection.models;
  const institutionId = new mongoose.Types.ObjectId();
  const base = { institutionId, academicYear: 2026, level: 'secondary',
    grade: 3, section: 'A', shift: 'morning', active: false };
  const [[key]] = courses.schema.indexes();
  const group = Object.fromEntries(Object.keys(key).map(field => [field, '$' + field]));
  const duplicates = await courses.aggregate([
    { $group: { _id: group, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } }, { $limit: 1 },
  ]);
  assert.equal(duplicates.length, 0);
  await courses.createIndexes();
  assert.ok((await courses.listIndexes()).some(i => i.unique && JSON.stringify(i.key) === JSON.stringify(key)));
  const rollback = new Error('rollback');
  await assert.rejects(connection.transaction(async session => {
    await courses.insertMany([base, {...base,shift:'night'}, {...base,academicYear:2027}], {session});
    await assert.rejects(new courses({...base,section:' a ',active:true}).save({session}),
      error => error.code === 11000 && Object.keys(error.keyPattern).join() === Object.keys(key).join());
    throw rollback;
  }), error => error === rollback);
  assert.equal(await courses.countDocuments({institutionId}), 0);
  const id=String(institutionId);
  const userId=new mongoose.Types.ObjectId();
  const assistantId=new mongoose.Types.ObjectId();
  const db={models:connection.models};
  const auth={authenticate:async role=>({
    user:{_id:role==='assistant'?assistantId:userId,session:{channel:'web'}},scope:{systemRole:role},
  })};
  const service=new CoursesService(db,auth);
  const path={id,year:'2026'};
  const input={level:'secondary',grade:3,section:'A',shift:'morning'};
  async function calendar(session) {
    const m=connection.models;
    await new m.institutions({_id:institutionId,name:'Prueba reversible',active:true,
      settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false,activeAcademicYear:2026},
      revision:1}).save({session});
    return await m.periods.insertMany([1,2,3].map(ordinal=>({
      institutionId,ordinal,academicYear:2026,isCurrent:ordinal===1,
    })),{session,ordered:true});
  }
  const auditFailure=new Error('simulated unavailable audit');
  await assert.rejects(connection.transaction(async session=>{
    await calendar(session);
    const unavailable={
      transaction:work=>work(session),
      models:{...connection.models,auditEvents:class {
        async save(options){
          assert.equal(options.session,session);
          assert.equal(await courses.countDocuments({institutionId}).session(session),1);
          throw auditFailure;
        }
      }},
    };
    await new CoursesService(unavailable,auth).save('owner',path,input);
    throw new Error('Missing audit failure');
  }),error=>error===auditFailure);
  assert.equal(await courses.countDocuments({institutionId}),0);
  await assert.rejects(connection.transaction(async session=>{
    db.transaction=work=>work(session);
    const m=db.models;
    const periods=await calendar(session);
    assert.deepEqual(await service.read('owner',path),[]);
    await assert.rejects(service.read('owner',{id,year:'2025'}),{status:404});
    const a=await service.save('owner',path,input);
    const target={...path,courseId:a.id};
    const b=await service.save('owner',path,{...input,section:'B'});
    const edited=await service.save('owner',target,{...input,shift:'night'});
    assert.equal(edited.shift,'night');
    await new m.enrollments({courseId:a.id,studentMembershipId:new mongoose.Types.ObjectId(),
      status:'active'}).save({session});
    await assert.rejects(service.save('owner',target,input),{status:409});
    const off=await service.save('owner',target,{active:false});
    assert.equal(off.active,false);
    assert.equal(off.enrollmentCount,1);
    assert.equal((await service.read('owner',path)).length,2);
    await assert.rejects(service.read('assistant',path),{status:404});
    const member=await new m.memberships({institutionId,userId:assistantId,roles:['assistant'],active:true}).save({session});
    const sample=data.classes[0];
    const [subject]=await m.subjects.insertMany([{institutionId,name:'Materia de prueba',active:true}],{session,ordered:true});
    await m.classes.insertMany([{institutionId,academicYear:2026,courseIds:[a.id],revision:1,
      subjectId:subject._id,teacherMembershipId:new mongoose.Types.ObjectId(),
      grants:[{membershipId:member._id,permissions:['compareGrades'],grantedByUserId:userId,grantedAt:new Date()}],
      gradingTerms:sample.gradingTerms.map((term,i)=>({...term,periodId:periods[i]._id})),
    }],{session,ordered:true});
    assert.deepEqual(await service.read('assistant',path),[]);
    await service.save('owner',target,{active:true});
    assert.deepEqual((await service.read('assistant',path)).map(row=>row.id),[a.id]);
    await m.subjects.updateOne({_id:subject._id},{$set:{active:false}},{session});
    assert.deepEqual(await service.read('assistant',path),[]);
    await m.subjects.updateOne({_id:subject._id},{$set:{active:true}},{session});
    await assert.rejects(service.read('assistant',{...path,courseId:b.id}),{status:404});
    await assert.rejects(service.save('assistant',target,{active:false}),{status:403});
    assert.equal((await service.read('assistant',target))[0].active,true);
    await m.memberships.updateOne({_id:member._id},{$set:{active:false}},{session});
    await assert.rejects(service.read('assistant',path),{status:404});
    await m.memberships.updateOne({_id:member._id},{$set:{active:true}},{session});
    await m.classes.updateOne({institutionId,courseIds:a.id},{$set:{grants:[]}},{session});
    await assert.rejects(service.read('assistant',target),{status:404});
    // Repeating an identical state must not generate another success.
    await service.save('owner',target,{active:true});
    const events=await m.auditEvents.find({institutionId}).sort({_id:1}).session(session).lean();
    const success=events.filter(e=>e.status==='success');
    assert.deepEqual(success.map(e=>e.action),['course.create','course.create','course.update',
      'course.deactivate','course.reactivate']);
    assert.ok(success.every(e=>e.actorUserId.equals(userId) && e.actorRole==='owner' &&
      e.academicYear===2026 && e.createdAt instanceof Date && e.target.collection==='courses'));
    assert.equal(success[0].courseBefore,undefined);
    assert.deepEqual(success[0].courseAfter,{...input,active:true});
    assert.deepEqual(success[2].courseBefore,success[0].courseAfter);
    assert.deepEqual(success[2].courseAfter,{...input,shift:'night',active:true});
    assert.equal(success[3].courseAfter.active,false);
    assert.equal(success[4].courseBefore.active,false);
    assert.equal(success[4].courseAfter.active,true);
    const denied=events.filter(e=>e.status==='denied');
    assert.deepEqual(denied.map(e=>e.action),['course.list','course.read','course.deactivate','course.list','course.read']);
    assert.ok(denied.every(e=>e.actorRole==='assistant' && e.actorUserId.equals(assistantId) &&
      !e.courseBefore && !e.courseAfter));
    assert.equal(String(denied.at(-1).target.documentId),a.id);
    // Restrict the owner's query to this transaction's synthetic school.
    const access=new AccessService({models:{auditEvents:{
      find:filter=>m.auditEvents.find({...filter,institutionId}).session(session),
    }}},auth);
    const history=await access.recent('owner');
    assert.equal(history.length,events.length);
    const update=history.find(e=>e.action==='course.update');
    assert.equal(update.academicYear,2026);
    assert.equal(update.courseBefore.shift,'morning');
    assert.equal(update.courseAfter.shift,'night');
    await assert.rejects(service.save('owner',path,{...input,section:'B'}),{status:409});
    throw rollback;
  }),error=>{if(error!==rollback) throw error; return true;});
  assert.equal(await courses.countDocuments({institutionId}),0);
  assert.equal(await connection.models.auditEvents.countDocuments({institutionId}),0);
  console.log('Course index, operations, permissions and audit verified. Transactions rolled back.');
}).catch(error => {
  console.error(error.name,error.path,error.stack?.split("\n").slice(1,22));
  process.exitCode = 1;
});
