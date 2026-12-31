import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { EnrollmentsService } from '../dist/modules/enrollments/enrollments.service.js';

const oid=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
await withDev(async connection=>{
  const m=connection.models;
  const institutionId=oid(), actor=oid(), id=String(institutionId);
  const auth={authenticate:async()=>({user:{_id:actor,session:{channel:'web'}},scope:{systemRole:'owner'}})};
  const ids=[oid(),oid(),oid()];
  const courseIds=[oid(),oid(),oid(),oid()];
  await assert.rejects(connection.transaction(async session=>{
    const service=new EnrollmentsService({models:m,transaction:work=>work(session)},auth);
    const run=(input,year='2026')=>service.directory('owner',{id,year},input);
    const add=(model,items)=>model.insertMany(items,{session,ordered:true});
    await add(m.institutions,[{_id:institutionId,name:'Escuela ficticia',active:true,settings:{
      activeAcademicYear:2026,timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false}}]);
    await add(m.periods,[2026,2027].flatMap(academicYear=>[1,2,3].map(ordinal=>({
      institutionId,academicYear,ordinal,isCurrent:ordinal===1}))));
    await add(m.courses,courseIds.map((_id,i)=>({_id,institutionId,academicYear:i===2?2027:2026,
      level:'secondary',grade:i===2?4:3,section:['A','B','A','C'][i],shift:i===1?'night':'morning',active:i!==3})));
    await add(m.users,ids.map((_id,i)=>({_id,studentCode:'EST-'+BigInt('0x'+_id),identityNumber:'TEST-'+_id,
      active:i!==0,preferences:{theme:'system'},profile:{displayName:['Alba','Zeta','Bravo'][i],hasSingleSurname:i===1,email:'demo@example.com',mobilePhone:'70000001'}})));
    const members=await add(m.memberships,ids.map((userId,i)=>({userId,institutionId:i===2?oid():institutionId,
      roles:['student'],active:true})));
    const enroll=(student,course)=>({studentId:String(ids[student]),courseId:String(courseIds[course])});
    const person=directory=>directory.students.find(row=>row.studentId===String(ids[0]));
    assert.equal((await run()).students.length,2);
    await assert.rejects(run(enroll(2,0)),{status:404});
    await assert.rejects(run(enroll(0,2)),{status:404});
    await assert.rejects(run(enroll(0,3)),{status:404});
    const initial=person(await run(enroll(0,0)));
    const previewRows=[...ids,oid()].map((userId,i)=>({
      row:i+3,identityNumber:'TEST-'+userId,displayName:i===0?'Alba':'Prueba',active:true,
    }));
    previewRows[0].email='demo@example.com';
    previewRows[0].mobilePhone='70000001';
    previewRows[1].email='test@example.com';
    previewRows[1].mobilePhone='70000002';
    const preview=course=>service.preview('owner',{id,year:'2026'},{courseId:String(courseIds[course]),rows:previewRows});
    const before=await m.auditEvents.countDocuments({institutionId}).session(session);
    const check=await preview(0);
    assert.deepEqual(check.results.map(r=>r.status),['enrolled','existing','conflict','new']);
    assert.deepEqual(check.results[0].differences,['active']);
    assert.deepEqual(check.results[1].differences,['displayName','hasSingleSurname','email','mobilePhone']);
    assert.deepEqual(check.results[2],{row:5,status:'conflict'});
    assert.doesNotMatch(JSON.stringify(check),/TEST-|Alba|Prueba|identityNumber|password|example.com|70000001/);
    const move=await preview(1);
    assert.equal(move.results[0].status,'transfer');
    assert.equal(move.results[0].fromCourseId,initial.courseId);
    await assert.rejects(preview(2),{status:404});
    await assert.rejects(preview(3),{status:404});
    assert.equal(await m.auditEvents.countDocuments({institutionId}).session(session),before);
    assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds}}).session(session),1);
    assert.equal(initial.active,false);
    assert.equal(initial.listNumber,1);
    assert.equal(person(await run(enroll(1,0))).listNumber,2);
    await assert.rejects(run(enroll(0,0)),{status:409});
    await assert.rejects(run(enroll(0,1)),{status:409});
    const offer=(row,index)=>({...enroll(0,index),confirmed:true,fromEnrollmentId:row.enrollmentId,revision:row.revision});
    const [seat]=await add(m.classEnrollments,[{institutionId,academicYear:2026,classId:oid(),
      enrollmentId:initial.enrollmentId,studentMembershipId:members[0]._id,status:'active',startsAt:new Date()}]);
    const [grade]=await add(m.grades,[{assessmentId:oid(),classEnrollmentId:seat._id,assignmentStatus:'assigned',
      revision:1,published:{score:25,result:'graded',version:1,revision:1,syncAttemptId:oid(),publishedAt:new Date()}}]);
    const next=person(await run(offer(initial,1)));
    assert.equal(next.listNumber,1);
    assert.equal(next.transfers[0].fromCourseId,String(courseIds[0]));
    assert.equal((await m.enrollments.findById(initial.enrollmentId).session(session)).status,'transferred');
    assert.equal((await m.classEnrollments.findById(seat._id).session(session)).status,'transferred');
    const back=person(await run(offer(next,0)));
    assert.equal(back.enrollmentId,initial.enrollmentId);
    assert.equal(back.transfers.length,2);
    await assert.rejects(run(offer(initial,1)),{status:409});
    assert.equal(await m.classEnrollments.countDocuments({studentMembershipId:members[0]._id,status:'active'}).session(session),0);
    assert.deepEqual((await m.grades.findById(grade._id).session(session)).toObject(),grade.toObject());
    const later=person(await run(enroll(0,2),'2027'));
    assert.equal(later.studentCode,initial.studentCode);
    assert.equal(later.transfers.length,0);
    assert.equal(person(await run()).courseId,initial.courseId);
    assert.equal(await m.auditEvents.countDocuments({institutionId,action:'enrollment.transfer'}).session(session),2);
    const selected=(await run()).students.filter(s=>s.courseId===String(courseIds[0])).map(s=>({
      studentId:s.studentId,fromEnrollmentId:s.enrollmentId,revision:s.revision}));
    assert.equal(selected.length,2);
    const batch={courseId:String(courseIds[1]),confirmed:true,students:selected};
    await assert.rejects(run({...batch,students:[selected[0],{...selected[1],revision:999}]}),{status:409});
    assert.equal((await run()).students.filter(s=>s.courseId===String(courseIds[0])).length,2);
    assert.equal((await run(batch)).students.filter(s=>s.courseId===batch.courseId).length,2);
    await assert.rejects(run(batch),{status:409});
    throw rollback;
  }),error=>error===rollback);
  assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds}}),0);
  assert.equal(await m.users.countDocuments({_id:{$in:ids}}),0);
  assert.equal(await m.auditEvents.countDocuments({institutionId}),0);
  console.log('M08.05 / M08.07 OK: preview, scope, duplicates, inactive login, order, transfer, return, grades, second year, rollback.');
});
