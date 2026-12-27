import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { build } from '../fixtures/build.mjs';
import { createApp } from '../dist/main.js';
import { AcademicService } from '../dist/modules/academic/academic.service.js';

function fixture() {
  const data = mongoose.mongo.BSON.EJSON.deserialize(build());
  for (const seat of data.classEnrollments) seat.startsAt = new Date(0);
  const same = (a,b) => String(a) === String(b);
  const match = (row,q) => Object.entries(q).every(([k,v]) => {
    if (k === '$or') return v.some(filter => match(row,filter));
    if (v == null) return row[k] == null;
    if (v.$in) return v.$in.some(id => same(row[k],id));
    if (v.$lte) return row[k] <= v.$lte;
    if (v.$gt) return row[k] > v.$gt;
    return same(row[k],v);
  });
  const models = Object.fromEntries(Object.entries(data).map(([name,rows]) => [name,{
    findOne: q => rows.find(row => match(row,q)),
    find: q => {
      const list = rows.filter(row => match(row,q));
      return name === 'periods' ? { sort: () => list.sort((a,b)=>a.ordinal-b.ordinal) } : list;
    },
  }]));
  const auth = { authenticate: async index => {
    const member = data.memberships.find(m => same(m._id,data.classEnrollments[index].studentMembershipId));
    return { user: { _id: member.userId, session: { channel: 'mobile' } }, scope: { membershipId: member._id } };
  }};
  const service = new AcademicService({ models },auth);
  return { data, auth, context: (index=0,period) => service.context(index,period) };
}

test('each student sees just their own class, across both parallels and three specialties',async()=>{
  const { data, context } = fixture();
  const pairs = new Set();
  for (const [i,seat] of data.classEnrollments.entries()) {
    const result = await context(i);
    assert.equal(result.enrollments.length,1);
    const { course, classes } = result.enrollments[0];
    assert.equal(classes.length,1);
    assert.ok(classes[0].classEnrollmentId.equals(seat._id));
    assert.ok(classes[0].classId.equals(seat.classId));
    assert.deepEqual(classes[0].categories.map(c=>c.maxPoints),[40,45]);
    assert.doesNotMatch(JSON.stringify(result),/grants|studentMembershipId|classroomCourseId|averagePublishedBy|password|teacherMembershipId/);
    pairs.add(course.section + classes[0].subject.name);
  }
  assert.equal(pairs.size,6);
});

test('defaults to current, permits earlier terms with their own limits, denies future and foreign IDs',async()=>{
  const { data,context } = fixture();
  const [one,two,three] = data.periods;
  two.isCurrent=true;
  three.isCurrent=false;
  data.classes[0].gradingTerms[0].categories[1].maxPoints=40;
  const current=await context();
  assert.ok(current.selectedPeriodId.equals(two._id));
  assert.deepEqual(current.periods.map(p=>p.available),[true,true,false]);
  const previous=await context(0,String(one._id));
  assert.equal(previous.enrollments[0].classes[0].categories[1].maxPoints,40);
  assert.equal(previous.enrollments[0].classes[0].categories[1].averageVisible,false);
  for(const id of [three._id,data.courses[0]._id]) await assert.rejects(context(0,String(id)),{status:403});
  one.isCurrent=true;
  await assert.rejects(context(),{status:409});
  one.isCurrent=two.isCurrent=false;
  await assert.rejects(context(),{status:409});
});

test('inactive, expired, inconsistent or unrelated seats grant no class',async()=>{
  for(const mutate of [
    d=>d.classEnrollments[0].endsAt=new Date(1),
    d=>d.classEnrollments[0].startsAt=new Date('2200-01-01'),
    d=>d.classEnrollments[0].status='withdrawn',
    d=>d.classEnrollments[0].enrollmentId=d.enrollments[1]._id,
    d=>d.classEnrollments[0].specialtyBlockCode='OTHER',
    d=>d.enrollments[0].status='inactive',
    d=>d.classes[0].courseIds=[],
    d=>d.subjects[0].active=false,
    d=>d.classes[0].academicYear++,
    d=>d.courses[0].active=false,
  ]) {
    const { data,context }=fixture();
    mutate(data);
    assert.deepEqual((await context()).enrollments.flatMap(e=>e.classes),[]);
  }
});

test('duplicate specialty assignments and web accounts are blocked',async()=>{
  const { data,auth,context }=fixture();
  data.classEnrollments.push({...data.classEnrollments[0],classId:data.classes[1]._id});
  await assert.rejects(context(),{status:409});
  for(const systemRole of ['owner','assistant']) {
    auth.authenticate=async()=>({user:{session:{channel:'web'}},scope:{systemRole}});
    await assert.rejects(context(),{status:403});
  }
});

test('HTTP requires a session and rejects attempts to select another student',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/academic/context';
  for(const [suffix,status] of [['',401],['?periodId=bad',400],['?studentCode=EST-000103',400],
    ['?academicYear=2026',400],['?classId=1',400]]) {
    assert.equal((await fetch(url+suffix)).status,status);
  }
});

test('a student can attend technical and PE classes together with separate subject colors',async()=>{
  const {data,context}=fixture();
  const seat=data.classEnrollments[0];
  const group=data.classes.find(row=>row._id.equals(seat.classId));
  const otherId=new mongoose.Types.ObjectId(), subjectId=new mongoose.Types.ObjectId();
  data.subjects.push({_id:subjectId,institutionId:group.institutionId,name:'Educación Física',color:'#059669',active:true});
  data.classes.push({...group,_id:otherId,subjectId,specialtyBlockCode:'PE'});
  data.classEnrollments.push({...seat,_id:new mongoose.Types.ObjectId(),classId:otherId,specialtyBlockCode:'PE'});
  const classes=(await context()).enrollments[0].classes;
  assert.equal(classes.length,2);
  assert.equal(classes.find(c=>c.specialtyBlockCode==='PE').subject.color,'#059669');
  assert.equal(classes.find(c=>c.specialtyBlockCode===seat.specialtyBlockCode).subject.color,'#7C3AED');
  assert.doesNotMatch(JSON.stringify(classes),/teacherId|teacherMembershipId|userId/);
});
