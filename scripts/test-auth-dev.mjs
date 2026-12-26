import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { withDev, batch } from './dev-data.mjs';
import { AuthService } from '../dist/modules/auth/auth.service.js';
import { hashPassword } from '../dist/modules/auth/password.js';

mongoose.set('transactionAsyncLocalStorage',true);
const rollback = new Error('rollback');
const denied = status => e => e.getStatus?.() === status;
await withDev(async(c, data)=>{
  const snapshot = () => c.db.collection('users').find({fixtureBatch:batch}).sort({_id:1}).toArray();
  const before = await snapshot();
  assert.equal(before.length, data.users.length);

  const secret = () => randomBytes(24).toString('hex');
  const [admin,assistant,student,replacement] = [secret(),secret(),secret(),secret()];
  await assert.rejects(c.transaction(async session=>{
    const auth = new AuthService({models:c.models,transaction:work=>work(session)});
    for (const [username,password] of [['demo-admin',admin],['demo-assistant',assistant]]) {
      const result=await c.models.users.updateOne({username,fixtureBatch:batch},
        {$set:{passwordHash:await hashPassword(password)}});
      assert.equal(result.matchedCount,1);
    }
    const login=async(...args)=>(args[0]==='web'?'Cookie ':'Bearer ')+(await auth.login(...args)).accessToken;
    const institution = data.institutions[0]._id;
    const disabled = await c.models.institutions.updateOne({_id:institution,fixtureBatch:batch},{$set:{active:false}});
    assert.equal(disabled.modifiedCount,1);
    await c.models.memberships.updateMany({fixtureBatch:batch,roles:{$in:['admin','assistant']}},{$set:{active:false}});
    const teacher=await login('web','demo-admin',admin);
    const luzmin=await login('web','demo-assistant',assistant);
    assert.deepEqual([...(await auth.me(teacher)).roles],['owner']);
    assert.deepEqual([...(await auth.me(luzmin)).roles],['assistant']);
    await c.models.institutions.updateOne({_id:institution,fixtureBatch:batch},{$set:{active:true}});
    await assert.rejects(auth.setStudentPassword(luzmin,'EST-000101',student),denied(403));
    await auth.setStudentPassword(teacher,'EST-000101',student);
    const mobile=await login('mobile','DEMO-A',student);
    assert.equal((await auth.me(mobile)).channel,'mobile');
    await assert.rejects(auth.setStudentPassword(mobile,'EST-000101',replacement),denied(403));
    await assert.rejects(login('web','DEMO-A',student),denied(401));
    await assert.rejects(login('mobile','demo-admin',admin),denied(401));
    await auth.setStudentPassword(teacher,'EST-000101',replacement);
    await assert.rejects(auth.me(mobile),denied(401));
    await assert.rejects(login('mobile','DEMO-A',student),denied(401));
    await assert.rejects(auth.me(teacher.replace('Cookie ','Bearer ')),denied(401));
    const first=await auth.login('mobile','DEMO-A',replacement);
    const second=await auth.refresh(first.refreshToken);
    assert.equal(+second.refreshExpiresAt,+first.refreshExpiresAt);
    await assert.rejects(auth.me('Bearer '+first.accessToken),denied(401));
    assert.equal((await auth.me('Bearer '+second.accessToken)).channel,'mobile');
    await assert.rejects(auth.refresh(first.refreshToken),denied(401));
    await assert.rejects(auth.refresh(second.refreshToken),denied(401));
    const renewed=await login('mobile','DEMO-A',replacement);
    await auth.logout(renewed);
    await assert.rejects(auth.me(renewed),denied(401));
    throw rollback;
  }),error=>error===rollback);
  assert.deepEqual(await snapshot(),before);
  console.log('Verified web, mobile, restrictions, reset, logout and rollback');
}).catch(error=>{
  console.error(error.name,error.code ?? '',error.getStatus?.(),error.stack?.split('\n').filter(l=>l.includes('test-auth-dev.mjs:')).slice(-2));
  process.exitCode=1;
});
