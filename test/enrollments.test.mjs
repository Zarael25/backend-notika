import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../dist/main.js';
import {EnrollmentsService} from '../dist/modules/enrollments/enrollments.service.js';

test('annual enrollment HTTP contract enforces scope and explicit transfer confirmation',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl();
  const id='1'.repeat(24);
  const base=url+'/api/v1/institutions/'+id+'/years/2026/enrollments';
  const send=(suffix='',input,headers={})=>fetch(base+suffix,{method:input?'POST':'GET',
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(input)});
  const create={studentId:'2'.repeat(24),courseId:'3'.repeat(24)};
  const transfer={...create,fromEnrollmentId:'4'.repeat(24),revision:0,confirmed:true};
  assert.equal((await send()).status,401);
  assert.equal((await send('',create,{cookie:'notika_web=test'})).status,403);
  assert.equal((await send('',transfer)).status,400);
  for(const patch of [{confirmed:false},{confirmed:'true'},{confirmed:undefined},{revision:-1},
    {fromEnrollmentId:'invalid'},{courseId:undefined},{studentId:'bad'},{listNumber:1}])
    assert.equal((await send('/transfer',{...transfer,...patch})).status,400);
  const batch={courseId:create.courseId,confirmed:true,students:[{studentId:create.studentId,fromEnrollmentId:transfer.fromEnrollmentId,revision:0}]};
  assert.equal((await send('/group-transfer',batch)).status,401);
  for (const patch of [{confirmed:false},{students:[]},{students:[null]},{students:[...batch.students,...batch.students]}])
    assert.equal((await send('/group-transfer',{...batch,...patch})).status,400);
  const preview={courseId:create.courseId,rows:[{row:3,displayName:'Vega Ana',identityNumber:'0012-X',active:false}]};
  assert.equal((await send('/preview',preview)).status,401);
  assert.equal((await send('/preview',preview,{cookie:'notika_web=test'})).status,403);
  for (const rows of [[],[null],[{}],[{...preview.rows[0],password:'bad'}],Array(101).fill(preview.rows[0])])
    assert.equal((await send('/preview',{...preview,rows})).status,400);
  const confirm={...preview.rows[0],courseId:create.courseId,action:'new',confirmed:true};
  assert.equal((await send('/confirm',confirm)).status,401);
  for(const patch of [{confirmed:false},{action:'enrolled'},{password:'x'},{row:1},{revision:-1},{confirmTransfer:'true'}])
    assert.equal((await send('/confirm',{...confirm,...patch})).status,400);
  const service=app.get(EnrollmentsService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(data){this.data=data;}
    async save(){events.push(this.data);}
  }}};
  for(const [channel,systemRole] of [['mobile',undefined],['web','assistant']]){
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    assert.equal((await send()).status,403);
    assert.equal((await send('',create)).status,403);
    assert.equal((await send('/transfer',transfer)).status,403);
    assert.equal((await send('/group-transfer',batch)).status,403);
    assert.equal((await send('/preview',preview)).status,403);
    assert.equal((await send('/confirm',confirm)).status,403);
  }
  assert.equal(events.length,12);
  for (const action of ['import.preview','import.confirm']) {
    const denials=events.filter(e=>e.action===action);
    assert.equal(denials.length,2);
    assert.ok(denials.every(e=>e.target.collection==='courses' && e.target.documentId===create.courseId));
  }
  assert.doesNotMatch(JSON.stringify(events),/0012-X|Vega|identityNumber|password|rows|displayName/);
  assert.ok(events.every(event=>event.status==='denied'));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/years/{year}/enrollments';
  assert.ok(spec.paths[path+'/preview'].post);
  assert.ok(spec.paths[path].get && spec.paths[path].post && spec.paths[path+'/transfer'].post);
});
