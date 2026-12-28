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

    const add=(model,items)=>model.insertMany(items,{session,ordered:true});
    await add(m.institutions,[{_id:institutionId,name:'Escuela ficticia',active:true,settings:{
      activeAcademicYear:2026,timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false}}]);
    await add(m.periods,[2026,2027].flatMap(academicYear=>[1,2,3].map(ordinal=>({
      institutionId,academicYear,ordinal,isCurrent:ordinal===1}))));
    await add(m.courses,courseIds.map((_id,i)=>({_id,institutionId,academicYear:i===2?2027:2026,
      level:'secondary',grade:i===2?4:3,section:['A','B','A','C'][i],shift:i===1?'night':'morning',active:i!==3})));
    await add(m.users,ids.map((_id,i)=>({_id,studentCode:'EST-'+BigInt('0x'+_id),identityNumber:'TEST-'+_id,
      active:i!==0,preferences:{theme:'system'},profile:{displayName:['Alba','Zeta','Bravo'][i],hasSingleSurname:i===1,email:'demo@example.com',mobilePhone:'70000001'}})));
    await add(m.memberships,ids.map((userId,i)=>({userId,institutionId:i===2?oid():institutionId,
      roles:['student'],active:true})));
    const path={id,year:'2026'};
    const input={row:3,courseId:String(courseIds[0]),displayName:'Prueba',active:false,
      identityNumber:'TEST-'+oid(),action:'new',confirmed:true};
    const save=row=>service.confirm('owner',path,row);
    const created=await save(input);
    assert.match(created.studentCode,/^EST-/);
    await assert.rejects(save(input),{status:409});
    assert.equal(await m.users.countDocuments({identityNumber:input.identityNumber,active:false}).session(session),1);
    const existing={...input,action:'existing',identityNumber:'TEST-'+ids[0],active:true,
      studentCode:'EST-'+BigInt('0x'+ids[0]),revision:0};
    await save(existing);
    await assert.rejects(save(existing),{status:409});
    const transfer={...existing,action:'transfer',revision:1,courseId:String(courseIds[1]),fromCourseId:existing.courseId};
    await assert.rejects(save(transfer),{status:409});
    await assert.rejects(save({...transfer,confirmTransfer:true,revision:0}),{status:409});
    await save({...transfer,confirmTransfer:true});
    await assert.rejects(save({...transfer,confirmTransfer:true}),{status:409});
    const unchanged=await m.users.findById(ids[0]).session(session);
    assert.equal(unchanged.active,false);
    assert.equal(unchanged.profile.displayName,'Alba');
    assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds},status:'active'}).session(session),2);
    assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds},status:'transferred'}).session(session),1);
    const events=await m.auditEvents.find({institutionId}).session(session).lean();
    assert.equal(events.filter(e=>e.action==='import.confirm' && e.status==='success').length,3);
    assert.doesNotMatch(JSON.stringify(events),/TEST-|Prueba|identityNumber|password|example.com|70000001|xlsx|displayName/);
    throw rollback;
  }),error=>error===rollback);
  assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds}}),0);
  assert.equal(await m.users.countDocuments({_id:{$in:ids}}),0);
  assert.equal(await m.auditEvents.countDocuments({institutionId}),0);
  console.log('M08.08 OK');
});
