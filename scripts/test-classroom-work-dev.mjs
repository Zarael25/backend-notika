import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { ClassesService } from '../dist/modules/classes/classes.service.js';

mongoose.set('transactionAsyncLocalStorage',true);
const oid=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
await withDev(async connection=>{
  const m=connection.models;
  const institutionId=oid(),owner=oid(),academicYear=2026;
  const school=String(institutionId),scope={institutionId,academicYear};
  const auth={authenticate:async role=>({user:{_id:owner,session:{channel:'web'}},scope:{systemRole:role}})};
  const source={topics:[{topicId:'demo',name:'2do Trimestre'}],
    works:[{id:'demo',title:'Ejercicio ficticio',topicId:'demo',state:'PUBLISHED',maxPoints:40,assigneeMode:'ALL_STUDENTS'}]};
  let classId;
  await assert.rejects(connection.transaction(async session=>{
    const directory=new ClassesService({models:m,transaction:work=>work(session)},auth,{work:async()=>source});
    await new m.institutions({_id:institutionId,name:'Prueba temporal',active:true,
      settings:{timeZone:'America/La_Paz',activeAcademicYear:academicYear,reviewTime:'20:00',automationEnabled:false}}).save({session});
    await m.periods.insertMany([1,2,3].map(ordinal=>({...scope,ordinal,isCurrent:ordinal===1})),{session,ordered:true});
    const teacher=await new m.teachers({institutionId,displayName:'Docente de prueba'}).save({session});
    const subject=await new m.subjects({institutionId,name:'Materia temporal'}).save({session});
    const course=await new m.courses({...scope,grade:3,section:'A',level:'secondary',shift:'morning'}).save({session});
    const group=await directory.create('owner',school,academicYear,{subjectId:subject.id,teacherId:teacher.id,courseIds:[course.id]});
    classId=group.id;
    const path={id:school,year:String(academicYear),classId};
    await assert.rejects(directory.work('assistant',path),{status:403});
    assert.equal((await directory.work('owner',path)).unlinked,true);
    await m.classes.updateOne({_id:classId},{$set:{classroomCourseId:'demo'}},{session});
    const read=()=>directory.work('owner',path);
    const {version}=await read();
    const input={confirmed:true,version,ordinal:2,items:[{id:'demo',number:2,category:'practice',reviewedRecipients:false}]};
    assert.equal((await directory.work('owner',path,input)).created,1);
    await assert.rejects(directory.work('owner',path,input),{status:409});
    source.works[0].title='Título nuevo';
    const result=await read();
    assert.equal(result.rows[0].code,'TP02');
    assert.equal(result.rows[0].title,source.works[0].title);
    assert.equal(await m.assessments.countDocuments({classId}).session(session),1);
    throw rollback;
  }),error=>{if (error!==rollback) throw error;return true;});
  assert.equal(await m.assessments.countDocuments({classId}),0);
  assert.equal(await m.institutions.countDocuments({_id:institutionId}),0);
  assert.equal(await m.auditEvents.countDocuments({actorUserId:owner}),0);
  console.log('M09.06 permissions, save, stale selection, renamed work and rollback verified.');
}).catch(error=>{console.error(error.name,error.status,error.code,error.stack?.split('\n').filter(s=>s.includes('test-classroom-work-dev')));process.exitCode=1;});
