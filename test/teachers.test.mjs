import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { TeachersService } from '../dist/modules/teachers/teachers.service.js';

test('teacher directory validates HTTP inputs, denies delegated and mobile access, and documents operations',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='1'.repeat(24), teacher='2'.repeat(24);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/teachers';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  const input={displayName:'Docente de prueba'};
  assert.equal((await send()).status,401);
  assert.equal((await send('POST','',input,{cookie:'notika_web=test'})).status,403);
  assert.equal((await send('GET','/invalid')).status,400);
  for (const change of [{displayName:'   '},{displayName:42},{displayName:'x'.repeat(161)},
      {userId:id},{password:'forbidden'},{active:true},{institutionId:id},{revision:1}])
    assert.equal((await send('POST','',{...input,...change})).status,400);
  assert.equal((await send('PUT','/'+teacher,input)).status,400);
  for (const patch of [{active:'true',revision:1},{active:true,revision:0},{active:false,revision:1,...input}])
    assert.equal((await send('PATCH','/'+teacher+'/status',patch)).status,400);

  const service=app.get(TeachersService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  for (const [channel,systemRole] of [['web','assistant'],['mobile',undefined],['mobile','owner']]) {
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    assert.equal((await send()).status,403);
    assert.equal((await send('GET','/'+teacher)).status,403);
    assert.equal((await send('POST','',input)).status,403);
    assert.equal((await send('PUT','/'+teacher,{...input,revision:1})).status,403);
    assert.equal((await send('PATCH','/'+teacher+'/status',{active:false,revision:1})).status,403);
  }
  assert.equal(events.length,15);
  assert.ok(events.every(e=>e.status==='denied' && !('displayName' in e)));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/teachers';
  assert.ok(spec.paths[path].get && spec.paths[path].post);
  assert.ok(spec.paths[path+'/{teacherId}'].get && spec.paths[path+'/{teacherId}'].put);
  assert.ok(spec.paths[path+'/{teacherId}/status'].patch);
});
