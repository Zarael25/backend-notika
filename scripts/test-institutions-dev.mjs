import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { withDev } from './dev-data.mjs';
import { InstitutionsService } from '../dist/modules/institutions/institutions.service.js';

mongoose.set('transactionAsyncLocalStorage',true);
const rollback = new Error('rollback');
const id = new mongoose.Types.ObjectId();
const owner = { user:{_id:id,session:{channel:'web'}},scope:{systemRole:'owner'} };
const assistant = {...owner,scope:{systemRole:'assistant'}};
const auth = {authenticate:async role=>role==='owner'?owner:assistant};
await withDev(async c=>{
  // Index DDL runs once outside the transaction. All test rows are rolled back.

  const marker = 'test-' + randomUUID();
  const sie = randomUUID().slice(0,12).toUpperCase();
  const db = {models:c.models};
  const service = new InstitutionsService(db,auth);
  await service.ensureIndexes();
  await assert.rejects(c.transaction(async session=>{
    db.transaction = work=>work(session);
    const first = await service.save('owner',{name:marker,sie,department:'La Paz'});
    assert.equal(first.academicYear,null);
    assert.equal(first.active,true);
    const [listed] = await service.list('owner',first.id);
    assert.equal(listed.sie,sie);
    assert.equal(listed.courses,0);
    assert.equal(listed.students,0);
    await assert.rejects(service.list('assistant',first.id),{status:404});
    const edited = await service.save('owner',{name:marker,active:false},{id:first.id,revision:first.revision});
    assert.equal(edited.revision,2);
    assert.equal(edited.active,false);
    assert.equal(edited.sie,undefined);
    await assert.rejects(service.save('owner',{name:marker,active:true},{id:first.id,revision:1}),{status:409});
    await service.save('owner',{name:marker});
    assert.equal(await c.models.auditEvents.countDocuments({actorUserId:id}),3);
    throw rollback;
  }),e=>e===rollback);
  await assert.rejects(c.transaction(async session=>{
    db.transaction = work=>work(session);
    await service.save('owner',{name:marker,sie});
    await service.save('owner',{name:marker,sie});
    throw new Error('duplicate accepted');
  }),e=>e.getStatus?.()===409);
  assert.equal(await c.models.institutions.countDocuments({name:marker}),0);
  assert.equal(await c.models.auditEvents.countDocuments({actorUserId:id}),0);
  console.log('Atlas OK: create, read, counts, role scope, update, version conflict, duplicate SIE, rollback');
}).catch(e=>{
  console.error(e.name,e.code,e.getStatus?.(),e.stack?.split('\n').filter(l=>l.includes('test-institutions-dev.mjs:')));
  process.exitCode=1;
});
