import { readFileSync } from 'node:fs';

export const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8').replace(/^\uFEFF/, ''));

// subject index, course index, practices, exams, optional recovery for P2
const cases = [
  [0, 1, [35, null, 25], [36, 39]],
  [0, 0, [35, 1, 25], [40, 45], 30],
  [1, 0, [32, 35, 40], [36, 39]],
  [1, 1, [10, 25, 35], [45, null]],
  [2, 0, [40, 40, 40], [45, 45]],
  [2, 1, [null, null, null], [1, 37]]
];

export function build() {
  const db = load('base.json');
  db.teachers = []; // Historical fixtures use teacherMembershipId.
  let next = 1000;
  const id = () => ({ $oid: (next++).toString(16).padStart(24, '0') });
  const add = (key, fields, template = 0) => {
    const row = { ...structuredClone(db[key][template]), ...fields, _id: id() };
    db[key].push(row);
    return row;
  };
  for (const name of ['Sistemas Informáticos', 'Electrónica']) {
    const subject = add('subjects', { name });
    const group = add('classes', { subjectId: subject._id, classroomCourseId: 'demo-' + db.subjects.length, grants: [] });
    for (const term of group.gradingTerms) for (const category of term.categories) {
      category.categoryId = id();
      if (name === 'Sistemas Informáticos' && term === group.gradingTerms[2] && category.code === 'exam') {
        Object.assign(category, { averageVisible: true, averagePublishedBy: group.teacherMembershipId,
          averagePublishedAt: term.categories[0].averagePublishedAt });
      }
    }
  }
  const unassigned = (assessmentId, classEnrollmentId) => db.grades.push({
    _id: id(), assessmentId, classEnrollmentId, assignmentStatus: 'unassigned'
  });
  for (const [s, group] of db.classes.entries()) {
    const classId = group._id;
    const { periodId, categories } = group.gradingTerms[2];
    const activities = ['P1','P2','P3','E1','E2'].map((code, i) => {
      if (!s && !i) return db.assessments[0];
      const category = categories[Number(i >= 3)];
      return add('assessments', { classId, code, title: 'Actividad ' + code,
        maxScore: category.maxPoints, categoryId: category.categoryId, externalId: 'demo-' + s + code });
    });
    if (!s) for (const a of activities.slice(1)) unassigned(a._id, db.classEnrollments[0]._id);
    const mappings = db.courses.map(({ _id: courseId, section }, c) => {
      const mapping = s || c ? add('sheetMappings', { classId, courseId, sheetRef: 'demo-' + s + section }) : db.sheetMappings[0];
      mapping.columns = activities.map((a, i) => ({ assessmentId: a._id, column: 'LMNFG'[i], expectedHeader: a.code + ' ' + a.title }));
      return mapping;
    });
    const batch = s ? add('importBatches', { classId, requestId: 'demo-import-' + s }) : db.importBatches[0];
    const review = s ? add('reviewBatches', { classId }) : db.reviewBatches[0];
    for (const [i, [subject, c, practices, exams, recovery]] of cases.entries()) {
      if (subject !== s) continue;
      const studentCode = 'EST-000' + (102 + i);
      const user = add('users', { studentCode, profile: { displayName: 'Estudiante Demo ' + (i + 2) },
        identityNumber: 'DEMO-' + i, classroomUserId: 'demo-student-' + i }, 2);
      const member = add('memberships', { userId: user._id }, 2);
      const studentMembershipId = member._id;
      const enrollment = add('enrollments', { studentMembershipId, courseId: db.courses[c]._id });
      const classEnrollmentId = add('classEnrollments', { studentMembershipId, enrollmentId: enrollment._id, classId })._id;
      const grades = [];
      for (const [j, score] of [...practices, ...exams].entries()) {
        const { _id: assessmentId, maxScore } = activities[j];
        if (score === null) { unassigned(assessmentId, classEnrollmentId); continue; }
        const row = add('importRows', { importBatchId: batch._id, assessmentId, classEnrollmentId, score, maxScore,
          externalSubmissionId: studentCode + '-' + j });
        const grade = add('grades', { assessmentId, classEnrollmentId, original: {score, importRowId: row._id} });
        grades.push({ grade, j });
        const values = recovery && j === 1 ? [score, recovery] : [score];
        let publicationVersion = 0;
        for (const [v, value] of values.entries()) {
          const revision = v + 1;
          const result = value === 1 ? 'notSubmitted' : 'graded';
          const fields = { gradeId: grade._id, revision, result, score: value, previousScore: v ? score : null };
          const proposal = add('gradeHistory', { ...fields, ...(v ? {} : { importRowId: row._id }) }, v * 2);
          const item = add('reviewItems', { reviewBatchId: v ? db.reviewBatches[1]._id : review._id,
            gradeHistoryId: proposal._id, gradeId: grade._id, revision }, v);
          const sync = add('syncAttempts', { gradeId: grade._id, revision, reviewItemId: item._id,
            operationId: studentCode + '-' + j + '-' + revision, sheetMappingId: mappings[c]._id, studentCode,
            cell: mappings[c].columns[j].column + (!s && !c ? 8 : 7), sentScore: value, readScore: value }, v);
          publicationVersion++;
          const published = add('gradeHistory', { ...fields, publicationVersion, syncAttemptId: sync._id }, v * 2 + 1);
          Object.assign(grade, { revision, hasDiscrepancy: value !== score, latestSyncAttemptId: sync._id,
            approvedReviewItemId: item._id, published: { result, score: value, revision, version: publicationVersion,
              syncAttemptId: sync._id, publishedAt: published.createdAt } });
        }
      }
      for (const [k, category] of categories.entries()) {
        const items = grades.filter(({j}) => Number(j >= 3) === k);
        if (!category.averageVisible || !items.length) continue;
        for (const version of recovery && !k ? [1,2] : [1]) {
          const scores = items.map(({grade}) => version === 1 ? grade.original.score : grade.published.score);
          const average = add('averagePublications', { classId, periodId, categoryId: category.categoryId,
            classEnrollmentId, version, maxPoints: category.maxPoints,
            score: Math.round(scores.reduce((a,b) => a+b, 0) / scores.length),
            gradeVersions: items.map(({grade}) => ({ gradeId: grade._id, version: Math.min(version, grade.published.version) })) }, version - 1);
          if (!recovery || k) delete average.supersededAt;
        }
      }
    }
  }
  return db;
}

if (import.meta.main) process.stdout.write(JSON.stringify(build(), null, 2) + '\n');
