import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { SubjectsService } from '../dist/modules/subjects/subjects.service.js';
import { classAssignment, classSeat } from '../dist/modules/classes/class.rules.js';

const oid=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
await withDev(async (connection,data)=>{
  const m=connection.models;
  await m.subjects.createIndexes();
  const nameIndex=(await m.subjects.listIndexes()).find(i=>i.key.institutionId && i.key.nameKey);
  assert.ok(nameIndex?.unique);
  assert.equal(nameIndex.partialFilterExpression.nameKey.$type,'string');
  await m.teachers.createIndexes();
  const teacherIndex=(await m.teachers.listIndexes()).find(i=>i.key.userId && i.key.institutionId);
  assert.ok(teacherIndex?.unique);
  assert.equal(teacherIndex.partialFilterExpression.userId.$type,'objectId');
  const blockIndex=(await m.classEnrollments.listIndexes()).find(i=>i.key.specialtyBlockCode);
  assert.ok(blockIndex?.unique);
  const institutionId=oid(), academicYear=2026;
  const scope={institutionId,academicYear};
  const courseIds=[oid(),oid()];
  await assert.rejects(connection.transaction(async session=>{
    const add=async (model,docs)=>model.insertMany(docs,{session,ordered:true});
    await add(m.institutions,[{_id:institutionId,name:'Escuela ficticia',active:true,
      exclusiveBlocks:[{code:'TECH',name:'Técnica'},{code:'PE',name:'Educación Física'}],
      settings:{timeZone:'America/La_Paz',activeAcademicYear:academicYear,reviewTime:'20:00',automationEnabled:false}}]);
    const periods=await add(m.periods,[1,2,3].map(ordinal=>({...scope,ordinal,isCurrent:ordinal===1})));
    const teachers=await add(m.teachers,['Uno','Dos'].map(displayName=>({institutionId,displayName})));
    assert.ok(teachers.every(t=>!t.userId));
    const courses=await add(m.courses,['A','B'].map((section,index)=>({...scope,_id:courseIds[index],section,grade:3,level:'secondary',shift:'morning'})));
    const [design,systems,pe,math,invalid]=await add(m.subjects,[
      ['Diseño Gráfico','TECH','#7C3AED'],['Sistemas Informáticos','TECH','#2563EB'],
      ['Educación Física Mujeres','PE','#059669'],['Matemática',undefined,'#D97706'],
      ['Bloque inexistente','OTHER','#DB2777'],
    ].map(([name,specialtyBlockCode,color])=>({institutionId,name,specialtyBlockCode,color})));
    const input={...scope,teacherId:teachers[0]._id,courseIds:courses.map(c=>c._id),subjectId:design._id};
    const assign=changes=>classAssignment(m,session,{...input,...changes});
    await assert.rejects(assign({teacherId:oid()}),{status:404});
    await assert.rejects(assign({subjectId:invalid._id}),{status:409});
    await assert.rejects(assign({courseIds:[courses[0]._id,courses[0]._id]}),{status:409});
    await assert.rejects(assign({courseIds:[oid()]}),{status:409});
    const groups=[];
    for (const subject of [design,systems,pe,math,math]) {
      const assignment=await assign({subjectId:subject._id,...(subject===math?
        {courseIds:[courses[groups.length-3]._id],teacherId:teachers[1]._id}:{})});
      const gradingTerms=periods.map((p,i)=>({periodId:p._id,categories:
        data.classes[0].gradingTerms[i].categories.map(c=>({...c,categoryId:oid()}))}));
      const [group]=await add(m.classes,[{...assignment,revision:1,grants:[],gradingTerms}]);
      groups.push(group);
    }
    assert.equal(groups[0].courseIds.length,2);
    const [student]=await add(m.memberships,[{institutionId,userId:oid(),roles:['student'],active:true}]);
    const [enrollment]=await add(m.enrollments,[{courseId:courses[0]._id,studentMembershipId:student._id,status:'active'}]);
    const seat=async index=>({...await classSeat(m,session,institutionId,academicYear,groups[index]._id,enrollment._id),
      startsAt:new Date(),status:'active'});
    await assert.rejects(seat(4),{status:409});
    const rows=await add(m.classEnrollments,[await seat(0),await seat(2),await seat(3)]);
    assert.deepEqual(rows.map(row=>row.specialtyBlockCode),['TECH','PE',undefined]);
    const assistant=oid();
    const auth={authenticate:async role=>({user:{_id:assistant,session:{channel:'web'}},scope:{systemRole:role}})};
    const catalog=new SubjectsService({models:m,transaction:work=>work(session)},auth);
    const [member]=await add(m.memberships,[{institutionId,userId:assistant,roles:['assistant'],active:true}]);
    const school=String(institutionId);
    assert.deepEqual(await catalog.read('assistant',school),[]);
    await m.classes.updateOne({_id:groups[3]._id},{$set:{grants:[{membershipId:member._id,
      permissions:['compareGrades'],grantedByUserId:oid(),grantedAt:new Date()}]}},{session});
    const assigned=await catalog.read('assistant',school);
    assert.equal(assigned.length,1);
    assert.equal(assigned[0].id,String(math._id));
    assert.deepEqual(assigned[0].groups[academicYear],[String(courses[0]._id)]);
    const [complete]=await catalog.read('owner',school,String(math._id));
    assert.equal(complete.groups[academicYear].length,2);
    await assert.rejects(catalog.read('assistant',school,String(design._id)),{status:404});
    await assert.rejects(catalog.save('owner',school,{subjectId:String(math._id),
      input:{active:false,revision:1}}),{status:409});
    await assert.rejects(catalog.save('owner',school,{input:{name:'matematica',color:'#123456'}}),{status:409});
    await m.memberships.updateOne({_id:member._id},{$set:{active:false}},{session});
    await assert.rejects(catalog.read('assistant',school),{status:404});
    const conflict=await seat(1);
    await assert.rejects(new m.classEnrollments(conflict).save({session}),
      error=>error.code===11000 && error.keyPattern?.specialtyBlockCode===1);
    throw rollback;
  }),error=>{if(error!==rollback) throw error;return true;});
  for (const name of ['teachers','courses','periods','classes','subjects','memberships','classEnrollments']) {
    assert.equal(await m[name].countDocuments({institutionId}),0);
  }
  assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds}}),0);
  assert.equal(await m.institutions.countDocuments({_id:institutionId}),0);
  console.log('Verified independent teachers, colors, separate and combined classes, exclusive blocks and rollback.');
},{prepareTeachers:true}).catch(error=>{
  console.error(error.name,error.code,error.status,error.stack?.split('\n').filter(line=>line.includes('test-classes-dev')));
  process.exitCode=1;
});
