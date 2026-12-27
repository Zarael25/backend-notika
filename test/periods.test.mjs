import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calendar,PeriodsService} from '../dist/modules/periods/periods.service.js';
import {createApp} from '../dist/main.js';
import {AuthService} from '../dist/modules/auth/auth.service.js';

const rows=(year,selected)=>[1,2,3].map(ordinal=>({
  _id:year+'-'+ordinal,ordinal,academicYear:year,isCurrent:ordinal===selected,
}));

test('no automatic calendar or synthetic year on first read',()=>{
  assert.deepEqual(calendar([],null,1),{activeAcademicYear:null,revision:1,years:[]});
});

test('only active year grants student access up to the selected term',()=>{
  for(const n of [1,2,3]){
    const [future,active]=calendar([...rows(2026,n),...rows(2027,1)],2026,5).years;
    assert.equal(future.academicYear,2027);
    assert.equal(future.selectedTerm,1);
    assert.ok(future.periods.every(p=>!p.isCurrent&&!p.available));
    assert.deepEqual(active.periods.map(p=>p.available),[true,n>=2,n===3]);
    assert.equal(active.periods.filter(p=>p.isCurrent).length,1);
  }
});

test('reject inconsistent calendars instead of assuming first term',()=>{
  const periods=rows(2026,2);
  for (const invalid of [[],periods.slice(1),rows(2026,4),rows(2027,1),
    [periods[0],periods[1],periods[1]],periods.map(p=>({...p,isCurrent:true}))])
    assert.throws(()=>calendar(invalid,2026,1),{status:409});
  assert.throws(()=>calendar(periods,null,1),{status:409});
});

test('mobile cannot access administrative calendars and assistants cannot change them',async()=>{
  for (const role of ['assistant','student']) {
    const auth={authenticate:async()=>({scope:{systemRole:role},user:{session:{channel:role==='student'?'mobile':'web'}}})};
    const service=new PeriodsService({},auth);
    await assert.rejects(service.save('','id',2026),{status:403});
    await assert.rejects(service.save('','id',2026,{ordinal:2,revision:1}),{status:403});
    if(role==='student') await assert.rejects(service.list('','id'),{status:403});
  }
});

test('period routes enforce credentials, client header, year, ordinal and revision',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='000000000000000000000001';
  const base=await app.getUrl()+'/api/v1/institutions/'+id+'/';
  const send=(path,method='GET',body,headers={})=>fetch(base+path,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  const year={academicYear:2026};
  assert.equal((await send('years')).status,401);
  assert.equal((await send('years/2026')).status,401);
  assert.equal((await send('years/x')).status,400);
  assert.equal((await send('years','POST',year,{cookie:'notika_web=test'})).status,403);
  assert.equal((await send('years','POST',year)).status,401);
  for(const body of [{},{academicYear:999},{academicYear:'2026'},{academicYear:2026.5},{...year,ordinal:3},{...year,institutionId:id}])
    assert.equal((await send('years','POST',body)).status,400);
  for(const body of [year,{...year,ordinal:1},{...year,ordinal:4,revision:1}])
    assert.equal((await send('current-period','PUT',body)).status,400);
  app.get(AuthService).authenticate=async()=>({scope:{systemRole:'assistant'},user:{session:{channel:'web'}}});
  assert.equal((await send('years','POST',year)).status,403);
});
