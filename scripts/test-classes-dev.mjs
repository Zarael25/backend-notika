import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev } from './dev-data.mjs';
import { ClassesService } from '../dist/modules/classes/classes.service.js';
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
  const userIds=[oid(),oid(),oid()];
  const auditFailure=new Error('Audit unavailable');
  await assert.rejects(connection.transaction(async session=>{
    await new m.institutions({_id:institutionId,name:'Prueba de auditoría',active:true,
      settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false}}).save({session});
    const db={transaction:work=>work(session),models:{...m,auditEvents:class {
      async save(options) {
        assert.equal(options.session,session);
        assert.equal(await m.subjects.countDocuments({institutionId}).session(session),1);
        throw auditFailure;
      }
    }}};
    const auth={authenticate:async()=>({user:{_id:oid(),session:{channel:'web'}},scope:{systemRole:'owner'}})};
    await new SubjectsService(db,auth).save('owner',String(institutionId),{input:{name:'Prueba',color:'#123456'}});
    throw new Error('Expected audit failure');
  }),error=>error===auditFailure);
  assert.equal(await m.subjects.countDocuments({institutionId}),0);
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
    await add(m.users,userIds.map((_id,i)=>({_id,profile:{displayName:['Zeta','Alfa','Beta'][i],hasSingleSurname:i===0},
      preferences:{theme:'system'},active:true,identityNumber:'TEST-'+_id,studentCode:'EST-'+BigInt('0x'+_id)})));
    const [student,second,third]=await add(m.memberships,userIds.map(userId=>({institutionId,userId,roles:['student'],active:true})));
    await add(m.enrollments,[{courseId:courses[0]._id,studentMembershipId:second._id,status:'active',listNumber:2},
      {courseId:courses[1]._id,studentMembershipId:third._id,status:'active'}]);
    const [enrollment]=await add(m.enrollments,[{courseId:courses[0]._id,studentMembershipId:student._id,status:'active',listNumber:9}]);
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
    const directory=new ClassesService({models:m,transaction:work=>work(session)},auth);
    const roster=(role,index,parallel)=>directory.roster(role,{id:school,year:String(academicYear),
      classId:String(groups[index]._id),courseId:String(courseIds[parallel])});
    const full=await roster('owner',0,0);
    assert.deepEqual(full.students.map(s=>[s.displayName,s.listNumber,s.status]),
      [['Zeta',1,'enrolled'],['Alfa',2,'unassigned']]);
    assert.equal(full.students[0].color,'#7C3AED');
    assert.ok(!('identityNumber' in full.students[0]));
    const alternative=await roster('owner',1,0);
    assert.equal(alternative.students[0].status,'alternative');
    assert.equal(alternative.students[0].subjectName,design.name);
    assert.deepEqual((await roster('owner',0,1)).students.map(s=>s.displayName),['Beta']);
    if (process.argv.includes('--registrations')) {
      const change=(index,parallel,row,action='enroll')=>directory.registration('owner',{
        id:school,year:String(academicYear),classId:String(groups[index]._id),courseId:String(courseIds[parallel])
      },{enrollmentId:row.enrollmentId,revision:row.revision,action,confirmed:true});
      const [first,other]=full.students;
      assert.ok(first.enrollmentId && other.enrollmentId);
      const future=new Date(Date.now()+3600000);
      await m.classEnrollments.updateOne({_id:rows[0]._id},{$set:{startsAt:future}},{session});
      await assert.rejects(change(0,0,first,'withdraw'),{status:409});
      await m.classEnrollments.updateOne({_id:rows[0]._id},{$set:{startsAt:new Date()}},{session});
      await assert.rejects(change(0,1,other),{status:404});
      await assert.rejects(change(4,0,other),{status:409});
      await assert.rejects(change(1,0,first),{status:409});
      const joined=await change(0,0,other);
      assert.equal(joined.students[1].status,'enrolled');
      await assert.rejects(change(0,0,other),{status:409});
      const closed=await change(0,0,joined.students[1],'withdraw');
      assert.equal(closed.students[1].status,'unassigned');
      const switched=await change(1,0,closed.students[1]);
      assert.equal(switched.students[1].status,'enrolled');
      assert.equal((await roster('owner',0,0)).students[1].status,'alternative');
      const b=(await roster('owner',0,1)).students[0];
      assert.equal((await change(0,1,b)).students[0].status,'enrolled');
      assert.equal(await m.classEnrollments.countDocuments({institutionId,status:'withdrawn',endsAt:{$type:'date'}}).session(session),1);
      throw rollback;
    }
    const seatId=rows[2]._id;
    const now=Date.now();
    for (const times of [{startsAt:new Date(now+3600000)},{startsAt:new Date(now-3600000),endsAt:new Date(now-1000)}]) {
      await m.classEnrollments.updateOne({_id:seatId},{$set:times},{session});
      assert.deepEqual((await roster('assistant',3,0)).students,[]);
    }
    await m.classEnrollments.updateOne({_id:seatId},{$set:{startsAt:new Date(now)},$unset:{endsAt:1}},{session});
    const restricted=await roster('assistant',3,0);
    assert.equal(restricted.enrolledOnly,true);
    assert.deepEqual(restricted.students.map(s=>s.displayName),['Zeta']);
    await assert.rejects(roster('owner',3,1),{status:404});
    await assert.rejects(roster('assistant',0,0),{status:404});
    const bySubject=(role,subject)=>directory.list(role,school,academicYear,{subjectId:String(subject._id)});
    const byTeacher=teacherId=>directory.list('owner',school,academicYear,{teacherId:String(teacherId)});
    assert.deepEqual((await byTeacher(teachers[1]._id)).map(row=>row.id).sort(),
      groups.slice(3).map(row=>String(row._id)).sort());
    assert.equal(new Set((await byTeacher(teachers[0]._id)).map(row=>row.subjectId)).size,3);
    await assert.rejects(byTeacher(oid()),{status:404});
    const byCourse=(role,index)=>directory.list(role,school,academicYear,{courseId:String(courses[index]._id)});
    const first=await byCourse('owner',0);
    assert.equal(first.length,4);
    assert.equal(first.find(row=>row.id===String(groups[0]._id)).courseIds.length,2);
    assert.ok(first.every(row=>row.subjectName && row.teacherName && row.subjectColor));
    assert.deepEqual((await byCourse('assistant',0)).map(row=>row.id),[String(groups[3]._id)]);
    await assert.rejects(byCourse('assistant',1),{status:404});
    const limited=await bySubject('assistant',math);
    assert.deepEqual(limited.map(row=>row.id),[String(groups[3]._id)]);
    assert.ok(limited[0].teacherName);
    assert.equal((await bySubject('owner',math)).length,2);
    assert.equal((await bySubject('owner',design))[0].courseIds.length,2);
    await assert.rejects(bySubject('assistant',design),{status:404});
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
    await assert.rejects(roster('assistant',3,0),{status:404});
    await assert.rejects(byCourse('assistant',0),{status:404});
    await assert.rejects(catalog.read('assistant',school),{status:404});
    const events=await m.auditEvents.find({institutionId}).session(session).lean();
    const attempts=events.filter(e=>e.actorRole==='assistant' && e.status==='denied');
    for (const action of ['class.bySubject','class.byCourse','class.roster','subject.read'])
      assert.ok(attempts.some(e=>e.action===action));
    const reads=events.filter(e=>e.action==='class.roster');
    assert.ok(reads.some(e=>e.status==='success' && e.actorRole==='assistant' &&
      String(e.classId)===String(groups[3]._id) && String(e.target.documentId)===String(courseIds[0])));
    assert.doesNotMatch(JSON.stringify(reads),/studentCode|EST-|displayName|Zeta|identityNumber|students/);
    const conflict=await seat(1);
    await assert.rejects(new m.classEnrollments(conflict).save({session}),
      error=>error.code===11000 && error.keyPattern?.specialtyBlockCode===1);
    throw rollback;
  }),error=>{if(error!==rollback) throw error;return true;});
  for (const name of ['teachers','courses','periods','classes','subjects','memberships','classEnrollments','auditEvents']) {
    assert.equal(await m[name].countDocuments({institutionId}),0);
  }
  assert.equal(await m.users.countDocuments({_id:{$in:userIds}}),0);
  assert.equal(await m.enrollments.countDocuments({courseId:{$in:courseIds}}),0);
  assert.equal(await m.institutions.countDocuments({_id:institutionId}),0);
  console.log('Verified independent teachers, colors, separate and combined classes, exclusive blocks and rollback.');
},{prepareTeachers:true}).catch(error=>{
  console.error(error.name,error.code,error.status,error.stack?.split('\n').filter(line=>line.includes('test-classes-dev')));
  process.exitCode=1;
});
