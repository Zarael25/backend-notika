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
    if (condition.$ne) return !(value??[]).some(id=>String(id)===String(condition.$ne));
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

import { categoryControl, confirmCopying, subtotalControl } from '../dist/modules/grades/evaluation-rules.js';

const control=(values,max=40)=>categoryControl(values.map((value,index)=>({assessmentId:String(index),
  ...(typeof value==='number'?{status:'graded',score:value}:{status:value})})),max);

test('M10.01 · direct points, empty categories, pending work and invalid observations',()=>{
  const complete=control([35,'unassigned',25]);
  assert.equal(complete.average,30);
  assert.equal(complete.counted,2);
  assert.equal(complete.provisional,false);
  for(const state of ['pendingGrade']){
    const partial=control([35,state,25]);
    assert.equal(partial.average,30);
    assert.equal(partial[state],1);
    assert.equal(partial.provisional,true);
    assert.equal(control([state]).average,null);
  }
  assert.equal(control(['unassigned']).average,null);
  assert.equal(control([]).average,null);
  const invalid=control([-1,41,NaN,Infinity,'review',35]);
  assert.equal(invalid.review,5);
  assert.equal(invalid.counted,1);
  assert.equal(invalid.average,35);
  assert.equal(invalid.provisional,true);
  assert.equal(control([45],45).average,45);
  assert.equal(control([45],40).average,null);
  assert.throws(()=>control([20],0));
});

test('M10.01 · pending and zero count as one, confirmed copying as two, recovery replaces the cell',()=>{
  const pending={assessmentId:'P2',status:'pendingDelivery'};
  const assigned={assessmentId:'P2',status:'pendingGrade'};
  const provisional=control([35,'pendingDelivery',25]);
  assert.equal(provisional.average,20);
  assert.equal(provisional.counted,3);
  assert.equal(provisional.provisional,true);
  assert.equal(control([0]).average,1);
  assert.equal(control([35,0,25]).average,20);
  for(const role of ['assistant','student']) assert.throws(()=>confirmCopying(assigned,role,true));
  assert.throws(()=>confirmCopying(assigned,'owner',false));
  for(const status of ['review','unassigned','pendingDelivery'])
    assert.throws(()=>confirmCopying({...pending,status},'owner',true));
  const missed=pending;
  const copied=confirmCopying(assigned,'owner',true);
  assert.equal(categoryControl([copied],40).average,2);
  assert.equal(categoryControl([copied],1).review,1);
  const recovered={assessmentId:'P2',status:'graded',score:30};
  const first={assessmentId:'P1',status:'graded',score:35},last={assessmentId:'P3',status:'graded',score:25};
  assert.equal(categoryControl([first,missed,last],40).average,20);
  assert.equal(categoryControl([first,recovered,last],40).average,30);
  assert.throws(()=>categoryControl([first,missed,recovered,last],40));
  assert.equal(categoryControl([{...copied,confirmed:false}],40).average,null);
});

test('M10.01 · each category rounds half up before its contribution to the subtotal',()=>{
  for(const [points,expected] of [[35.4,35],[35.5,36],[35.8,36]])
    assert.equal(control([points]).average,expected);
  assert.equal(control([1.1,1.2,1.3,2.4]).average,2);
  const practice=control([32,35,40]),exam=control([36,39],45);
  assert.equal(practice.average,36);
  assert.equal(exam.average,38);
  assert.deepEqual(subtotalControl(practice,exam),{points:74,provisional:false});
  assert.deepEqual(subtotalControl(control([35,25,'pendingGrade']),exam),{points:68,provisional:true});
  assert.equal(subtotalControl(practice,control([])),null);
});

import {savedCell,readGradebook} from '../dist/modules/classes/gradebook.js';

test('M10.02 · missing, unassigned, pending, protected and legacy readings stay distinct',()=>{
  assert.equal(savedCell().status,'missing');
  assert.equal(savedCell(undefined,{status:'ignored'}).status,'unassigned');
  assert.equal(savedCell(undefined,{status:'invalid',observed:0}).status,'review');
  const grade={assignmentStatus:'assigned',original:{score:1,basis:'pendingDelivery'},draft:{score:1}};
  assert.equal(savedCell(grade,{status:'matched',delivery:'pendingDelivery'}).status,'pendingDelivery');
  const value=savedCell({...grade,draft:{score:32},published:{score:20},hasDiscrepancy:true});
  assert.deepEqual([value.status,value.original,value.draft,value.published],['review',1,32,20]);
});

test('M10.02 · missing class delegation stops a read before retrieving student data',async()=>{
  const query=value=>({session:async()=>value});
  const models={institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    periods:{find:()=>query([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1})))},
    memberships:{findOne:()=>query({_id:'member'})},
    classes:{findOne:q=>{
      assert.equal(q.grants.$elemMatch.membershipId,'member');
      assert.equal(q._id,'class');
      return query(null);
    }}};
  await assert.rejects(readGradebook(models,{}, {id:'school',year:'2026',classId:'class',ordinal:'2'},
    {assistant:true,id:'user'}),{status:404});
});

import {gradeControls} from '../dist/modules/classes/gradebook.js';
test('M10.08 · saved cells use applicable scores, rounded categories and independent versions',()=>{
  const score=n=>({status:'graded',original:n,draft:n});
  const run=(middle,exam=score(35.5))=>gradeControls([0,1,2,3].map(i=>({id:String(i),category:i===3?'exam':'practice'})),
    [score(35),middle,score(25),exam],{practice:40,exam:45});
  for(const [middle,avg,provisional] of [
    [{status:'unassigned'},30,false],[{...score(39),localExcluded:true},30,false],
    [{...score(1),status:'pendingDelivery'},20,true],[{status:'pendingGrade'},30,true],
    [score(0),20,false],[{...score(2),draftResult:'copied'},21,false],
    [{...score(1),basis:'pendingDelivery',source:'manual',draft:30},30,false],
    [{...score(13),status:'review'},30,true]]){
    const {summary}=run(middle);
    assert.equal(summary.practice.average,avg);
    assert.deepEqual(summary.subtotal,{points:avg+36,provisional});
  }
  const controls=run({...score(1),basis:'pendingDelivery',source:'manual',draft:30});
  assert.equal(controls.original.practice.average,20);
  assert.equal(controls.draft.practice.average,30);
  assert.equal(controls.published.subtotal,null);
  assert.equal(run(score(35),{status:'pendingGrade'}).summary.subtotal,null);
  assert.equal(run({...score(22),status:'review',published:27}).published.practice.average,27);
  assert.equal(run({...score(22),draftResult:'pendingGrade',draft:undefined,published:20}).summary.practice.average,30);
});

test('M10.09 · comparison checks the specific grant before reading the roster',async()=>{
  const result=value=>({session:async()=>value});
  const m={institutions:{findOne:()=>result({settings:{activeAcademicYear:2026}})},
    periods:{find:()=>result([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1})))},
    memberships:{findOne:()=>result({_id:'member',id:'member'})},
    classes:{findOne:q=>{
      assert.deepEqual(q.grants.$elemMatch,{membershipId:'member',permissions:'compareGrades'});
      return result(null);
    }}};
  await assert.rejects(readGradebook(m,{}, {id:'school',year:'2026',classId:'class',ordinal:'2'},
    {assistant:true,id:'user'},true),{status:404});
});
test('M10.09 · pending proposal and discrepancy keep the last publication unchanged',()=>{
  const g={assignmentStatus:'assigned',original:{score:32},draft:{score:34,source:'manual',status:'pending'},published:{score:29,result:'graded'}};
  for(const conflict of [false,true]){
    const c=savedCell({...g,hasDiscrepancy:conflict});
    assert.equal(c.status,conflict?'review':'graded');
    assert.deepEqual([c.original,c.draft,c.published],[32,34,29]);
    const t=gradeControls([{id:'p',category:'practice'}],[c],{practice:40,exam:45});
    assert.equal(t.published.practice.average,29);
    assert.equal(t.summary.practice.average,conflict?null:34);
  }
});

test('M11.07 · global owner evidence must match the batch and cannot bypass publication checks',async()=>{
  const {query,data,p2}=fixture();
  const sync=data.syncAttempts.find(s=>s._id.equals(p2.published.syncAttemptId));
  const approval=data.reviewItems.find(r=>r._id.equals(sync.reviewItemId));
  const batch=data.reviewBatches.find(b=>b._id.equals(approval.reviewBatchId));
  const activity=data.assessments.find(a=>a._id.equals(p2.assessmentId));
  const owner=new mongoose.Types.ObjectId();
  data.users.push({_id:owner,systemRole:'owner'});
  delete approval.decidedBy;delete batch.teacherMembershipId;
  Object.assign(approval,{ownerUserId:owner,score:p2.published.score,studentCode:sync.studentCode});
  Object.assign(batch,{ownerUserId:owner,periodId:activity.periodId,classId:activity.classId});
  const scores=async()=>(await query()).categories[0].activities.map(a=>a.score);
  assert.deepEqual(await scores(),[35,30,25]);
  batch.ownerUserId=new mongoose.Types.ObjectId();
  assert.deepEqual(await scores(),[35,25]);
  batch.ownerUserId=owner;data.users.at(-1).systemRole='assistant';
  assert.deepEqual(await scores(),[35,25]);
});

test('M11.09 · a local exclusion hides the grade and its dependent average',async()=>{
  const {query,data,p2}=fixture();
  data.assessments.find(a=>a._id.equals(p2.assessmentId)).excludedSeats=[p2.classEnrollmentId];
  const [practice]=(await query()).categories;
  assert.deepEqual(practice.activities.map(a=>a.score),[35,25]);
  assert.ok(!('average' in practice));
});
