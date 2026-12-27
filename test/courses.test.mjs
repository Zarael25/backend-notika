import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { registerModels } from '../dist/database/models.js';
import { requireCourseYear, requireUnlinkedCourse } from '../dist/modules/courses/course.rules.js';

const db = mongoose.createConnection();
after(() => db.destroy());
const { courses } = registerModels(db);
const base = { institutionId: new mongoose.Types.ObjectId(), academicYear: 2026,
  level: 'secondary', grade: 3, section: ' a ', shift: 'morning' };

test('courses normalize sections, start active and reserve the same key when inactive', async () => {
  const course = new courses(base);
  await course.validate();
  assert.equal(course.section, 'A');
  assert.equal(course.active, true);
  const [[keys, options]] = courses.schema.indexes();
  assert.deepEqual(Object.keys(keys), ['institutionId','academicYear','level','grade','section','shift']);
  assert.equal(options.unique, true);
  assert.equal(options.partialFilterExpression, undefined);
});

test('course boundaries follow the web form', async () => {
  for (const [level, grade, shift] of [['initial',2,'night'],['primary',6,'afternoon'],['secondary',6,'morning']]) {
    await new courses({...base, level, grade, shift}).validate();
  }
  for (const change of [{grade:0},{grade:1.5},{grade:7},{level:'initial'},{level:'other'},
    {shift:'other'},{section:'  '},{section:'ABCDE'},{academicYear:999},{academicYear:10000}]) {
    await assert.rejects(new courses({...base,...change}).validate(), {name:'ValidationError'});
  }
});

const query = result => ({session: async () => result});
test('a course requires an active school and a registered year, including non-current years', async () => {
  const rows = [2026,2027].flatMap(academicYear => [1,2,3].map(ordinal =>
    ({academicYear,ordinal,isCurrent:ordinal===1})));
  const models = {
    institutions:{findOne: filter => {
      assert.deepEqual(filter,{_id:'school',active:true});
      return query({settings:{activeAcademicYear:2026}});
    }},
    periods:{find: filter => {
      assert.deepEqual(filter,{institutionId:'school'});
      return query(rows);
    }},
  };
  const check = year => requireCourseYear(models,{},'school',year);
  await check(2027);
  await assert.rejects(check(2028),{status:404});
  rows.pop();
  await assert.rejects(check(2027),{status:409});
  models.institutions.findOne = () => query(null);
  await assert.rejects(check(2026),{status:404});
});

test('each historical reference independently protects a course', async () => {
  const names = ['classes','enrollments','sheetMappings'];
  for (const linked of [...names,null]) {
    const models = Object.fromEntries(names.map(name => [name,{exists: filter => {
      assert.deepEqual(filter, name==='classes' ? {courseIds:'id'} : {courseId:'id'});
      return query(name===linked);
    }}]));
    const result = requireUnlinkedCourse(models,{},'id');
    if (linked) await assert.rejects(result,{status:409});
    else await result;
  }
});
import { createApp } from '../dist/main.js';
import { AuthService } from '../dist/modules/auth/auth.service.js';
import { CoursesService } from '../dist/modules/courses/courses.service.js';

test('course paths, request validation, web credentials and role boundaries',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id=String(base.institutionId);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/years/2026/courses';
  const send=(suffix='',method='GET',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  const input={level:'secondary',grade:3,section:' a ',shift:'morning'};
  assert.equal((await send()).status,401);
  assert.equal((await send('/invalid')).status,400);
  assert.equal((await send('','POST',input,{cookie:'notika_web=test'})).status,403);
  for (const data of [{grade:7},{section:' '},{section:'ABCDE'},{grade:'3'},{shift:'bad'},
      {level:'bad'},{institutionId:id},{active:false},{academicYear:2025}])
    assert.equal((await send('','POST',{...input,...data})).status,400);
  assert.equal((await send('/'+id+'/status','PATCH',{active:'false'})).status,400);
  const auth=app.get(AuthService);
  const denied=[];
  const service=app.get(CoursesService);
  service.db={transaction:work=>work({}),models:{
    auditEvents:class {
      constructor(event){this.event=event;}
      async save(){denied.push(this.event);}
    },
  }};
  auth.authenticate=async()=>({scope:{systemRole:'student'},user:{_id:id,session:{channel:'mobile'}}});
  assert.equal((await send()).status,403);
  auth.authenticate=async()=>({scope:{systemRole:'assistant'},user:{_id:id,session:{channel:'web'}}});
  assert.equal((await send('','POST',input)).status,403);
  assert.equal((await send('/'+id,'PUT',input)).status,403);
  assert.equal((await send('/'+id+'/status','PATCH',{active:true})).status,403);
  assert.equal((await send('/'+id+'/status','PATCH',{active:false})).status,403);
  assert.deepEqual(denied.map(e=>e.action),['course.list','course.create','course.update','course.reactivate','course.deactivate']);
  assert.ok(denied.every(e=>e.status==='denied' && e.actorUserId===id && e.academicYear===2026 &&
    !e.courseBefore && !e.courseAfter && !('session' in e)));
  assert.equal(denied[0].actorRole,'student');
  assert.equal(denied[1].actorRole,'assistant');
  assert.deepEqual(denied[2].target,{collection:'courses',documentId:id});
  auth.authenticate=async()=>({scope:{systemRole:'owner'},user:{_id:id,session:{channel:'web'}}});
  assert.equal((await send('','POST',{...input,level:'initial'})).status,400);
  service.save=async(_,path,data)=>({...path,...data});
  const result=await send('','POST',input);
  assert.equal(result.status,201);
  assert.deepEqual(await result.json(),{id,year:'2026',...input,section:'A'});
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/years/{year}/courses';
  assert.ok(spec.paths[path].get && spec.paths[path].post);
  assert.ok(spec.paths[path+'/{courseId}'].put && spec.paths[path+'/{courseId}'].get);
  assert.ok(spec.paths[path+'/{courseId}/status'].patch);
});
