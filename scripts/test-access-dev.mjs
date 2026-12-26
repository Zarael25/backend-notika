import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withDev,batch } from './dev-data.mjs';
import { AccessService } from '../dist/modules/access/access.service.js';

mongoose.set('transactionAsyncLocalStorage',true);
const rollback = new Error('test rollback');
await withDev(async(c,data)=>{
  const group = data.classes[0];
  const id = String(group._id);
  const delegate = String(group.grants[0].membershipId);
  const seats = data.classEnrollments;
  const snapshot = ()=>c.db.collection('classes').findOne({_id:group._id,fixtureBatch:batch});
  const before = await snapshot();
  assert(before);
  await assert.rejects(c.transaction(async session=>{
    const db = {models:c.models,transaction:work=>work(session)};
    // Test the policy after authentication, using actual development IDs.
    const actors = ['owner','assistant','student'];
    const auth = {authenticate:async role=>({
      user:{_id:data.users[actors.indexOf(role)]._id,session:{channel:role==='student'?'mobile':'web'}},
      scope:role==='student'?{membershipId:seats[0].studentMembershipId}:{systemRole:role},
    })};
    const access = new AccessService(db,auth);
    const denied = e=>e.getStatus?.()===403;
    const check = (role,action,seat)=>access.authorize(role,id,action,seat);
    await check('owner','approveGrades');
    await check('assistant','compareGrades');
    await assert.rejects(check('assistant','approveGrades'),denied);
    await assert.rejects(check('assistant','sendNotifications'),denied);
    await assert.rejects(access.authorize('assistant',String(data.classes[1]._id),'compareGrades'),denied);
    await assert.rejects(access.setGrant('assistant',id,delegate,[]),denied);
    await assert.rejects(access.recent('assistant'),denied);
    await check('student','readOwnGrades',String(seats[0]._id));
    await assert.rejects(check('student','readOwnGrades',String(seats[1]._id)),denied);
    await assert.rejects(check('student','compareGrades'),denied);
    await access.setGrant('owner',id,delegate,[]);
    await assert.rejects(check('assistant','compareGrades'),denied);
    await access.setGrant('owner',id,delegate,['prepareAdjustments']);
    await check('assistant','prepareAdjustments');
    await assert.rejects(check('assistant','compareGrades'),denied);
    const logs=await access.recent('owner');
    assert(logs.some(e=>e.action==='revokeGrant' && e.status==='success'));
    assert(logs.some(e=>e.action==='access.sendNotifications' && e.status==='denied'));
    throw rollback;
  }),e=>e===rollback);
  assert.deepEqual(await snapshot(),before);
  console.log('Verified class, seat, grants, revocation, audit and rollback');
}).catch(e=>{console.error(e.name,e.code,e.cause?.name,e.cause?.code,e.cause?.stack?.split('\n').filter(l=>l.includes('test-access-dev.mjs:')).slice(-2));process.exitCode=1});
