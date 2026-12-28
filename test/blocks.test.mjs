import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { SubjectsService } from '../dist/modules/subjects/subjects.service.js';

test('exclusive blocks validate inputs and require the web owner',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='1'.repeat(24), subject='2'.repeat(24);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/exclusive-blocks';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  const block={name:'Técnica',code:'TEC-1',subjectIds:[subject]};
  const input={revision:0,blocks:[block]};
  assert.equal((await send()).status,401);
  for (const change of [{code:' '},{name:'  '},{code:'*'},{subjectIds:[id,id]},{subjectIds:[42]},{active:true}])
    assert.equal((await send('PUT','',{revision:0,blocks:[{...block,...change}]})).status,400);
  const service=app.get(SubjectsService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  for (const [channel,systemRole] of [['web','assistant'],['mobile',undefined],['mobile','owner']]) {
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    assert.equal((await send()).status,403);
    assert.equal((await send('PUT','',input)).status,403);
  }
  assert.equal(events.length,6);
  assert.ok(events.every(e=>e.status==='denied'));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/exclusive-blocks';
  assert.ok(spec.paths[path].get && spec.paths[path].put);
});
