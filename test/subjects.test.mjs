import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { SubjectsService, nameKey } from '../dist/modules/subjects/subjects.service.js';

test('institutional subject names ignore accents, case and extra spaces',()=>{
  assert.equal(nameKey('  EDUCACIÓN   Física  '),nameKey('educacion fisica'));
  assert.notEqual(nameKey('Educación Física Mujeres'),nameKey('Educación Física Hombres'));
});

test('subjects validate inputs, protect writes, and expose five operations in Swagger',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='1'.repeat(24), subject='2'.repeat(24);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/subjects';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  const input={name:'Diseño Gráfico',color:'#7C3AED'};
  assert.equal((await send()).status,401);
  assert.equal((await send('POST','',input,{cookie:'notika_web=test'})).status,403);
  assert.equal((await send('GET','/invalid')).status,400);
  for (const change of [{name:'   '},{name:42},{name:'x'.repeat(161)},{color:undefined},{color:'red'},
      {color:'#fff'},{color:'#12345G'},{color:null},{specialtyBlockCode:'TECH'},{groups:{}},
      {active:true},{institutionId:id},{revision:1}])
    assert.equal((await send('POST','',{...input,...change})).status,400);
  assert.equal((await send('PUT','/'+subject,input)).status,400);
  assert.equal((await send('PATCH','/'+subject+'/status',{active:'true',revision:1})).status,400);
  const service=app.get(SubjectsService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  for (const [channel,systemRole] of [['web','assistant'],['mobile',undefined],['mobile','owner']]) {
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    if(channel==='mobile') assert.equal((await send()).status,403);
    assert.equal((await send('POST','',input)).status,403);
    assert.equal((await send('PUT','/'+subject,{...input,revision:1})).status,403);
    assert.equal((await send('PATCH','/'+subject+'/status',{active:false,revision:1})).status,403);
  }
  assert.equal(events.length,11);
  assert.ok(events.every(e=>e.status==='denied'));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/subjects';
  assert.ok(spec.paths[path].get && spec.paths[path].post);
  assert.ok(spec.paths[path+'/{subjectId}'].get && spec.paths[path+'/{subjectId}'].put);
  assert.ok(spec.paths[path+'/{subjectId}/status'].patch);
});
