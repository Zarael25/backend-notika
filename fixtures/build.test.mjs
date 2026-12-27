import test from 'node:test';
import assert from 'node:assert/strict';
import { build, load } from './build.mjs';

const db = build();
const docs = Object.values(db).flat();
const same = (a,b) => a.$oid === b.$oid;
const get = (key,id) => db[key].find(x => same(x._id,id));
const indexes = load('indexes.json').filter(x => x.unique);
function unique(data) {
  for (const {collection,key,partialFilterExpression = {}} of indexes) {
    const seen = new Set();
    for (const row of data[collection]) {
      if (!Object.entries(partialFilterExpression).every(([k,v]) =>
        v.$type === "objectId" ? !!row[k]?.$oid : v.$type ? typeof row[k] === v.$type : row[k] === v)) continue;
      const value = JSON.stringify(Object.keys(key).map(k => row[k]));
      assert(!seen.has(value), collection);
      seen.add(value);
    }
  }
}
test('stable batch and complete references', () => {
  assert.deepEqual(build(),db);
  assert.equal(Object.keys(db).length,24);
  const ids = new Set(docs.map(x => x._id.$oid));
  assert.equal(ids.size,docs.length);
  for (const group of db.classes) for (const term of group.gradingTerms) {
    for (const cat of term.categories) ids.add(cat.categoryId.$oid);
  }
  for (const [,id] of JSON.stringify(db).matchAll(/"\$oid":"([^"]+)"/g)) assert(ids.has(id));
  assert.equal(indexes.length,22);
  unique(db);
});
test('duplicate cell, second current term and competing specialty fail', () => {
  for (const key of ['grades','periods','classEnrollments']) {
    const copy = structuredClone(db);
    const row = structuredClone(copy[key].at(-1));
    if (key === 'periods') copy.periods[0].isCurrent = true;
    else {
      if (key === 'classEnrollments') row.classId = copy.classes[0]._id;
      copy[key].push(row);
    }
    assert.throws(() => unique(copy), {message:key});
  }
});
test('transfer preserves inactive enrollment', () => {
  const copy = structuredClone(db);
  const old = copy.classEnrollments.at(-1);
  copy.classEnrollments.push({...old,classId:copy.classes[0]._id});
  old.status = 'inactive';
  unique(copy);
});
function validateTerm(term) {
  assert.equal(new Set(term.categories.map(x=>x.code)).size,term.categories.length);
}
test('two sections per specialty and distinct categories per term', () => {
  assert.equal(db.classEnrollments.length,7);
  for (const group of db.classes) {
    const members = db.classEnrollments.filter(x=>same(x.classId,group._id));
    const courses = members.map(x=>get('enrollments',x.enrollmentId).courseId.$oid);
    assert.deepEqual(new Set(courses),new Set(group.courseIds.map(x=>x.$oid)));
    assert.equal(group.gradingTerms.length,3);
    group.gradingTerms.forEach(validateTerm);
    const term = structuredClone(group.gradingTerms[0]);
    term.categories.push(term.categories[0]);
    assert.throws(()=>validateTerm(term));
  }
});
const valid = (score,max) => Number.isFinite(score) && score >= 1 && score <= max;
const canPublish = (grade,item,sync) => item.decision === 'approved' &&
  same(item.gradeId,grade._id) && same(sync.reviewItemId,item._id) && same(sync.gradeId,grade._id) &&
  grade.revision === item.revision && sync.revision === grade.revision &&
  sync.status === 'verified' && sync.sentScore === sync.readScore &&
  get('gradeHistory',item.gradeHistoryId).score === sync.sentScore;
test('every published score traces to its own roster, import, approval and cell', () => {
  for (const g of db.grades) {
    const a = get('assessments',g.assessmentId);
    const seat = get('classEnrollments',g.classEnrollmentId);
    assert(same(a.classId,seat.classId));
    if (g.assignmentStatus === 'unassigned') {
      assert(!g.published && !g.original);
      continue;
    }
    const sync = get('syncAttempts',g.published.syncAttemptId);
    const item = get('reviewItems',g.approvedReviewItemId);
    assert(canPublish(g,item,sync));
    assert(valid(g.published.score,a.maxScore));
    assert.equal(g.published.score,sync.readScore);
    assert.equal(get('importRows',g.original.importRowId).score,g.original.score);
    const mapping = get('sheetMappings',sync.sheetMappingId);
    assert(same(mapping.courseId,get('enrollments',seat.enrollmentId).courseId));
    assert(same(mapping.classId,a.classId));
    assert.equal(sync.cell[0],mapping.columns.find(x=>same(x.assessmentId,a._id)).column);
    assert.equal(sync.studentCode,get('users',get('memberships',seat.studentMembershipId).userId).studentCode);
  }
});
test('reject zero, excess and stale or divergent results', () => {
  for (const [n,max] of [[0,40],[41,40],[46,45]]) assert(!valid(n,max));
  const g = db.grades[0], item = db.reviewItems[1], sync = db.syncAttempts[1];
  assert(!canPublish({...g,revision:3},item,sync));
  assert(!canPublish(g,item,{...sync,readScore:1}));
  assert(!canPublish(g,{...item,decision:'rejected'},sync));
});
test('recalculate all visible versions from history, never expose hidden categories', () => {
  for (const average of db.averagePublications) {
    const group = get('classes',average.classId);
    const term = group.gradingTerms.find(t=>same(t.periodId,average.periodId));
    assert(term.categories.find(c=>same(c.categoryId,average.categoryId)).averageVisible);
    const values = average.gradeVersions.map(({gradeId,version}) => {
      const events = db.gradeHistory.filter(e=>same(e.gradeId,gradeId) && e.action==='published');
      const matches = events.filter(e => e.publicationVersion === version);
      assert.equal(matches.length,1);
      return matches[0].score;
    });
    assert.equal(Math.round(values.reduce((a,b)=>a+b,0)/values.length),average.score);
  }
  const scores = i => db.averagePublications.filter(x=>same(x.classEnrollmentId,db.classEnrollments[i]._id)).map(x=>x.score);
  assert.deepEqual(scores(1),[30]);
  assert.deepEqual(scores(2),[20,30]);
  assert.deepEqual(scores(3),[36,38]);
  assert.deepEqual(scores(6),[]);
});

test('one current period, correct grade scales and limited assistant access', () => {
  const current = db.periods.filter(t => t.isCurrent);
  assert.deepEqual(current.map(t => t.ordinal),[3]);
  const assistant = db.memberships.find(m => m.roles.includes('assistant'));
  const delegated = db.classes.flatMap(c => c.grants.filter(g => same(g.membershipId,assistant._id)));
  assert.equal(delegated.length,1);
  assert.deepEqual(delegated[0].permissions,['compareGrades','prepareAdjustments']);
  for (const a of db.assessments) {
    const term = get('classes',a.classId).gradingTerms.find(t=>same(t.periodId,a.periodId));
    const category = term.categories.find(c=>same(c.categoryId,a.categoryId));
    assert.equal(a.maxScore,category.maxPoints);
    assert.equal(a.maxScore,category.code==='practice' ? 40 : 45);
  }
});
test('each historical publication follows teacher approval and verified readback', () => {
  const keys = new Set();
  for (const event of db.gradeHistory.filter(e=>e.action==='published')) {
    const key = event.gradeId.$oid + ':' + event.publicationVersion;
    assert(!keys.has(key));
    keys.add(key);
    const sync = get('syncAttempts',event.syncAttemptId);
    const item = get('reviewItems',sync.reviewItemId);
    const batch = get('reviewBatches',item.reviewBatchId);
    const proposal = get('gradeHistory',item.gradeHistoryId);
    const grade = get('grades',event.gradeId);
    const group = get('classes',get('assessments',grade.assessmentId).classId);
    assert(same(batch.classId,group._id) && same(group.teacherMembershipId,item.decidedBy));
    assert(same(proposal.gradeId,event.gradeId) && proposal.revision===event.revision);
    assert(canPublish({...grade,revision:event.revision},item,sync));
    assert.equal(event.score,sync.readScore);
    const times = [proposal.createdAt,batch.createdAt,batch.reauthenticatedAt,item.decidedAt,
      sync.writtenAt,sync.verifiedAt,event.createdAt].map(t=>Date.parse(t.$date));
    assert(times.every((t,i)=>Number.isFinite(t) && (!i || t>=times[i-1])));
    if (same(grade.published.syncAttemptId,sync._id)) assert.equal(event.publicationVersion,grade.published.version);
  }
});
test('notification belongs to its recipient and explicitly authorized grade version', () => {
  for (const notice of db.notifications) {
    const batch = get('notificationBatches',notice.notificationBatchId);
    assert.deepEqual(batch.channels,['inbox']);
    assert(get('memberships',batch.adminId).roles.includes('admin'));
    for (const ref of notice.gradeVersions) {
      const grade = get('grades',ref.gradeId);
      const seat = get('classEnrollments',grade.classEnrollmentId);
      assert(same(seat.classId,batch.classId));
      assert(same(get('memberships',seat.studentMembershipId).userId,notice.userId));
      const event = db.gradeHistory.find(e=>same(e.gradeId,ref.gradeId) && e.publicationVersion===ref.version);
      assert(event.createdAt.$date <= batch.authorizedAt.$date && batch.authorizedAt.$date <= notice.deliveredAt.$date);
    }
  }
});

test('owner uniqueness applies even when inactive and allows multiple assistants', () => {
  const copy = structuredClone(db);
  copy.users.push({username:'another-assistant',systemRole:'assistant'});
  unique(copy);
  copy.users.push({username:'another-owner',systemRole:'owner',active:false});
  assert.throws(() => unique(copy), {message:'users'});
});
