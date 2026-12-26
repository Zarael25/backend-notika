import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { withDev, batch } from './dev-data.mjs';
import { AuthService } from '../dist/modules/auth/auth.service.js';
import { hashPassword } from '../dist/modules/auth/password.js';
import { AcademicService } from '../dist/modules/academic/academic.service.js';
import { GradesService } from '../dist/modules/grades/grades.service.js';

mongoose.set('transactionAsyncLocalStorage', true);
const rollback = new Error('rollback');
await withDev(async (c, data) => {
  const filter = { fixtureBatch: batch, studentCode: 'EST-000103' };
  const snapshot = () => c.db.collection('users').findOne(filter);
  const before = await snapshot();
  assert.ok(before?.identityNumber);
  const password = randomBytes(24).toString('hex');
  const passwordHash = await hashPassword(password);
  await assert.rejects(c.transaction(async session => {
    const db = { models: c.models, transaction: work => work(session) };
    const auth = new AuthService(db);
    const academic = new AcademicService(db, auth);
    const grades = new GradesService(db, auth, academic);
    const result = await c.models.users.updateOne(filter, { $set: { passwordHash } });
    assert.equal(result.matchedCount, 1);
    const login = await auth.login('mobile', before.identityNumber, password);
    const header = 'Bearer ' + login.accessToken;
    const context = await academic.context(header);
    const seat = String(context.enrollments[0].classes[0].classEnrollmentId);
    const response = await grades.list(header, seat);
    const practice = response.categories.find(c => c.code === 'practice');
    const exam = response.categories.find(c => c.code === 'exam');
    assert.equal(practice.activities.find(a => a.code === 'P2')?.score, 30);
    assert.equal(practice.average, 30);
    assert.equal(practice.maxPoints, 40);
    assert.equal(exam.activities.length, 2);
    assert.ok(!('average' in exam) && !('subtotal' in response));
    await assert.rejects(grades.list(header, String(data.classEnrollments[0]._id)), { status: 403 });
    const earlier = await grades.list(header, seat, String(context.periods[0].id));
    assert.ok(earlier.categories.every(c => !c.activities.length && !('average' in c)));
    throw rollback;
  }), error => error === rollback);
  assert.deepEqual(await snapshot(), before);
  console.log('EST-000103: P2 30/40, average 30/40, exams hidden, seat isolation, empty term and rollback verified');
}).catch(error => {
  console.error(error.name, error.code ?? '', error.getStatus?.(),
    error.stack?.split('\n').filter(l => l.includes('test-grades-dev.mjs:')).slice(-2));
  process.exitCode = 1;
});
