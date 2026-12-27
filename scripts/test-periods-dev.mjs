import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {withDev} from './dev-data.mjs';
import {PeriodsService} from '../dist/modules/periods/periods.service.js';

mongoose.set('transactionAsyncLocalStorage',true);
const rollback=new Error('rollback');
await withDev(async c=>{
  const ids=[new mongoose.Types.ObjectId(),new mongoose.Types.ObjectId()];
  const [id,other]=ids.map(String);
  const userId=new mongoose.Types.ObjectId();
  const auth={authenticate:async()=>({user:{_id:userId,session:{channel:'web'}},scope:{systemRole:'owner'}})};
  const db={models:c.models};
  const service=new PeriodsService(db,auth);
  await service.ensureIndexes();
  await assert.rejects(c.transaction(async session=>{
    db.transaction=work=>work(session);
    await c.models.institutions.insertMany(ids.map(_id=>({_id,name:'Prueba reversible',active:true,
      settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false},revision:1})),{session});
    const list=()=>service.list('',id);
    assert.deepEqual((await list()).years,[]);
    const first=await service.save('',id,2026);
    assert.equal(first.activeAcademicYear,2026);
    assert.deepEqual(first.years[0].periods.map(p=>p.available),[true,false,false]);
    await assert.rejects(service.save('',id,2026),{status:409});
    const next=await service.save('',id,2027);
    assert.equal(next.activeAcademicYear,2026);
    assert.deepEqual(next.years[0].periods.map(p=>p.available),[false,false,false]);
    const set=(academicYear,ordinal,revision)=>service.save('',id,academicYear,{academicYear,ordinal,revision});
    await assert.rejects(set(2026,3,first.revision),{status:409});
    const third=await set(2026,3,next.revision);
    assert.deepEqual(third.years[1].periods.map(p=>p.available),[true,true,true]);
    const second=await set(2026,2,third.revision);
    assert.deepEqual(second.years[1].periods.map(p=>p.available),[true,true,false]);
    const switched=await set(2027,1,second.revision);
    assert.equal(switched.activeAcademicYear,2027);
    assert.equal((await service.list('',id,2026)).selectedTerm,2);
    assert.equal((await service.save('',other,2026)).activeAcademicYear,2026);
    assert.equal((await list()).activeAcademicYear,2027);
    assert.equal(await c.models.auditEvents.countDocuments({actorUserId:userId}),6);
    throw rollback;
  }),e=>e===rollback);
  assert.equal(await c.models.institutions.countDocuments({_id:{$in:ids}}),0);
  assert.equal(await c.models.periods.countDocuments({institutionId:{$in:ids}}),0);
  assert.equal(await c.models.auditEvents.countDocuments({actorUserId:userId}),0);
  console.log('Atlas OK: empty, creation, duplicate, visibility, rollback to earlier term, stale version, isolation and rollback');
  console.log('Current total periods:',await c.models.periods.countDocuments());
}).catch(e=>{console.error(e.name,e.code,e.getStatus?.(),e.stack?.split('\n').filter(l=>l.includes('test-periods-dev.mjs:')));process.exitCode=1});
