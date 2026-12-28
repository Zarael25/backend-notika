import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { ClassesService } from '../dist/modules/classes/classes.service.js';
import { readRoster } from '../dist/modules/classes/roster.js';

test('mixed roster prioritizes single surnames and numbers both groups consecutively',async()=>{
  const query=data=>({select(){return this},session:async()=>data});
  const collection=data=>({find:()=>query(data)});
  const users=['Bravo','Zeta','Ávila','Ávila','Vega','Alba'].map((displayName,i)=>({
    _id:i,studentCode:'EST-'+[1,2,4,3,5,6][i],
    profile:i===0 ? {displayName} : {displayName,hasSingleSurname:i!==5},
  }));
  const models={
    institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    periods:collection([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1}))),
    classes:{findOne:()=>query({_id:'class',subjectId:'subject'})},
    courses:{findOne:()=>query({active:true})},subjects:collection([{_id:'subject',active:true}]),
    classEnrollments:collection([]),users:collection(users),
    memberships:collection(users.map(({_id})=>({_id,userId:_id}))),
    enrollments:collection(users.map(({_id})=>({_id,studentMembershipId:_id,listNumber:[1,9][_id]}))),
  };
  const {students}=await readRoster(models,{},{
    id:'school',year:2026,classId:'class',courseId:'course'
  },{id:'owner',assistant:false});
  assert.deepEqual(students.map(s=>s.studentCode),['EST-3','EST-4','EST-5','EST-2','EST-6','EST-1']);
  assert.deepEqual(students.map(s=>s.listNumber),[1,2,3,4,5,6]);
  assert.deepEqual(students[3],{revision:0,enrollmentId:'1',displayName:'Zeta',studentCode:'EST-2',listNumber:4,status:'unassigned'});
  models.memberships.findOne=()=>query({_id:'assistant'});
  models.classEnrollments=collection([{enrollmentId:1,studentMembershipId:1,classId:'class'}]);
  const restricted=await readRoster(models,{},{
    id:'school',year:2026,classId:'class',courseId:'course'
  },{id:'assistant',assistant:true});
  assert.ok(!('enrollmentId' in restricted.students[0]));
  assert.deepEqual(restricted.students.map(s=>[s.studentCode,s.listNumber]),[['EST-2',4]]);
});

test('classes enforce web ownership, three terms and unique courses',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='1'.repeat(24), subject='2'.repeat(24);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/years/2026/classes';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  assert.equal((await send('GET','/by-subject/bad')).status,400);
  assert.equal((await send('GET','/by-subject/'+subject)).status,401);
  assert.equal((await send('GET','/by-teacher/bad')).status,400);
  assert.equal((await send('GET','/by-teacher/'+id)).status,401);
  assert.equal((await send('GET','/by-course/bad')).status,400);
  assert.equal((await send('GET','/by-course/'+id)).status,401);
  const roster='/'+id+'/courses/'+subject+'/roster';
  const route=roster.replace('/roster','/registrations');
  const groupRoute=roster.replace('/roster','/group-registration');
  const change={action:'enroll',confirmed:true,revision:0,enrollmentId:subject};
  const entry={enrollmentId:subject,revision:0};
  const group={students:[entry,{...entry,enrollmentId:id}],confirmed:true};
  assert.equal((await send('POST',groupRoute,group)).status,401);
  for (const patch of [{students:[]},{students:[entry,entry]},{students:[null]},{students:[change]},
    {students:[{...entry,revision:-1}]},{confirmed:false},{action:'withdraw'}])
    assert.equal((await send('POST',groupRoute,{...group,...patch})).status,400);
  assert.equal((await send('POST',route,change)).status,401);
  for (const patch of [{action:'switch'},{revision:-1},{confirmed:false},{enrollmentId:'bad'},{specialtyBlockCode:'x'}])
    assert.equal((await send('POST',route,{...change,...patch})).status,400);
  assert.equal((await send('GET',roster)).status,401);
  assert.equal((await send('GET','/bad/courses/'+subject+'/roster')).status,400);
  const input={teacherId:id,subjectId:subject,courseIds:[id],terms:Array(3).fill({practice:40,exam:45})};
  assert.equal((await send()).status,401);
  for(const change of [{courseIds:[]},{courseIds:[id,id]},{grants:[]},{terms:[]},
    {terms:[...input.terms,{exam:40,practice:40}]},{terms:[...input.terms.slice(1),{practice:0,exam:1}]},
    {terms:[...input.terms.slice(1),{practice:40,exam:45,averageVisible:true}]}])
    assert.equal((await send('POST','',{...input,...change})).status,400);
  const service=app.get(ClassesService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  for (const [channel,systemRole] of [['web','assistant'],['mobile',undefined],['mobile','owner']]) {
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    assert.equal((await send('GET','/by-teacher/'+id)).status,403);
    assert.equal((await send('POST',groupRoute,group)).status,403);
    assert.equal((await send('POST',route,change)).status,403);
    if (channel==='mobile') assert.equal((await send('GET',roster)).status,403);
    if (channel==='mobile') assert.equal((await send('GET','/by-course/'+id)).status,403);
    if (channel==='mobile') assert.equal((await send('GET','/by-subject/'+subject)).status,403);
    assert.equal((await send()).status,403);
    assert.equal((await send('POST','',input)).status,403);
  }
  assert.equal(events.length,21);
  assert.ok(events.every(e=>e.status==='denied'));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/years/{year}/classes';
  assert.ok(spec.paths[path+'/by-subject/{subjectId}'].get);
  assert.ok(spec.paths[path+'/by-teacher/{teacherId}'].get);
  assert.ok(spec.paths[path+'/by-course/{courseId}'].get);
  assert.ok(spec.paths[path+'/{classId}/courses/{courseId}/roster'].get);
  assert.ok(spec.paths[path].get && spec.paths[path].post);
});
