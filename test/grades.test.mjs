import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { build } from '../fixtures/build.mjs';
import { createApp } from '../dist/main.js';
import { GradesService } from '../dist/modules/grades/grades.service.js';

function fixture(index = 2) {
  const data = mongoose.mongo.BSON.EJSON.deserialize(build());
  const seat = data.classEnrollments[index];
  const group = data.classes.find(g => g._id.equals(seat.classId));
  const term = group.gradingTerms[2];
  const student = data.users.find(u => u._id.equals(data.memberships.find(m => m._id.equals(seat.studentMembershipId)).userId));
  const match = (row, filter) => Object.entries(filter).every(([path, condition]) => {
    const value = path.split('.').reduce((obj, key) => obj?.[key], row);
    if (condition == null) return value == null;
    if (condition.$in) return condition.$in.some(id => String(id) === String(value));
    if (condition.$lte) return value <= condition.$lte;
    return String(condition) === String(value);
  });
  const models = Object.fromEntries(Object.entries(data).map(([name,rows]) => [name, {
    find(filter) {
      const list = rows.filter(row => match(row,filter));
      return name === 'assessments' ? { sort: () => list } : list;
    },
  }]));
  const events = [];
  models.auditEvents = class { constructor(event) { events.push(event); } async save() {} };
  const auth = { authenticate: async () => ({ user: student }) };
  const academic = { forStudent: async (_, periodId) => {
    if (periodId && !term.periodId.equals(periodId)) throw Object.assign(new Error(), {status:403});
    return { institution:{id:seat.institutionId}, selectedPeriodId:term.periodId, enrollments:[{classes:[{
      classId:seat.classId, classEnrollmentId:seat._id,
      categories:term.categories.map(c=>({...c,id:c.categoryId})),
    }]}] };
  }};
  const service = new GradesService({models},auth,academic);
  const p2 = data.grades.find(g=>g.classEnrollmentId.equals(seat._id) &&
    g.assessmentId.equals(data.assessments.find(a=>a.code==='P2')._id));
  return { data, p2, events, query: (id=String(seat._id),period) => service.list('mobile',id,period) };
}

test('recovery replaces the original and exposes only the published practice average',async()=>{
  const {query}=fixture();
  const response=await query();
  const [practice,exam]=response.categories;
  assert.deepEqual(practice.activities.map(a=>a.score),[35,30,25]);
  assert.equal(practice.average,30);
  assert.deepEqual(exam.activities.map(a=>a.score),[40,45]);
  assert.ok(!('average' in exam));
  assert.doesNotMatch(JSON.stringify(response),/subtotal|original|draft|revision|studentCode|syncAttempt|reason|gradeHistory|externalId|discrepancy/i);
});

test('newer draft, failed sync and discrepancy do not displace a verified snapshot',async()=>{
  const {query,p2}=fixture();
  const before=await query();
  p2.revision++;
  p2.draft={score:40,revision:p2.revision,status:'failed'};
  p2.latestSyncAttemptId=new mongoose.Types.ObjectId();
  p2.approvedReviewItemId=new mongoose.Types.ObjectId();
  p2.hasDiscrepancy=true;
  assert.deepEqual(await query(),before);
});

test('invalid approval or sheet evidence removes the affected score and dependent average',async()=>{
  for (const change of [
    ({sync})=>sync.status='mismatch', ({sync})=>sync.readScore=40,
    ({sync})=>sync.studentCode='OTHER', ({sync})=>sync.revision++,
    ({approval})=>approval.decision='rejected', ({approval})=>approval.revision++,
    ({proposal})=>proposal.score=40, ({p2})=>delete p2.published,
  ]) {
    const {query,data,p2}=fixture();
    const sync=data.syncAttempts.find(s=>s._id.equals(p2.published.syncAttemptId));
    const approval=data.reviewItems.find(r=>r._id.equals(sync.reviewItemId));
    const proposal=data.gradeHistory.find(h=>h._id.equals(approval.gradeHistoryId));
    change({sync,approval,proposal,p2});
    const [practice]=(await query()).categories;
    assert.deepEqual(practice.activities.map(a=>a.score),[35,25]);
    assert.ok(!('average' in practice));
  }
});

test('unassigned activities do not appear, a published non-submission is 1',async()=>{
  const first=await fixture(1).query();
  assert.deepEqual(first.categories[0].activities.map(a=>a.code),['P1','P3']);
  const last=await fixture(6).query();
  assert.deepEqual(last.categories[0].activities,[]);
  assert.equal(last.categories[1].activities[0].score,1);
  assert.equal(last.categories[1].activities[0].result,'notSubmitted');
});

test('an average requires visibility and the exact current versions',async()=>{
  const {query,data,p2}=fixture();
  const average=data.averagePublications.find(a=>a.classEnrollmentId.equals(p2.classEnrollmentId) && !a.supersededAt);
  average.gradeVersions[1].version=1;
  assert.ok(!('average' in (await query()).categories[0]));
  average.gradeVersions[1].version=2;
  data.classes[0].gradingTerms[2].categories[0].averageVisible=false;
  assert.ok(!('average' in (await query()).categories[0]));
});

test('other seats, unknown seats and unavailable periods cannot be read',async()=>{
  const {query,data,events}=fixture();
  for(const id of [data.classEnrollments[0]._id,new mongoose.Types.ObjectId()]) {
    await assert.rejects(query(String(id)),{status:403});
    assert.equal(events.at(-1).status,'denied');
  }
  await assert.rejects(query(undefined,String(new mongoose.Types.ObjectId())),{status:403});
});

test('HTTP requires a valid seat, rejects extra identity parameters and requires authentication',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/grades';
  const seat='?classEnrollmentId=000000000000000000000010';
  for(const [suffix,status] of [['',400],['?classEnrollmentId=x',400],[seat,401],
    [seat+'&periodId=3',400],[seat+'&studentCode=EST-000103',400]]) {
    assert.equal((await fetch(url+suffix)).status,status);
  }
});
