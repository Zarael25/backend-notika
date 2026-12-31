import { ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { AcademicService } from '../academic/academic.service';
import { record } from '../audit/record';
import { AuthService } from '../auth/auth.service';

type Version = { gradeId: unknown; version: number };

function exactVersions(versions: Version[], published: Map<string, number>) {
  return published.size > 0 && versions.length === published.size &&
    new Set(versions.map(v => String(v.gradeId))).size === published.size &&
    versions.every(v => published.get(String(v.gradeId)) === v.version);
}

@Injectable()
export class GradesService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService,
    private readonly academic: AcademicService) {}

  async list(header: string, classEnrollmentId: string, periodId?: string) {
    const actor = await this.auth.authenticate(header);
    const context = await this.academic.forStudent(actor, periodId);
    const group = context.enrollments.flatMap(e => e.classes)
      .find(c => c.classEnrollmentId.equals(classEnrollmentId));
    await record(this.db, {
      actorUserId: actor.user._id, actorRole: 'student', institutionId: context.institution.id,
      classId: group?.classId, action: 'access.readOwnGrades', status: group ? 'success' : 'denied',
      target: { collection: 'classEnrollments', documentId: classEnrollmentId },
    });
    if (!group) throw new ForbiddenException();

    const m = this.db.models;
    const term = { classId: group.classId, periodId: context.selectedPeriodId };
    const now = new Date();
    const assessments = await m.assessments.find({ ...term, active: true, excludedSeats:{$ne:classEnrollmentId},
      categoryId: { $in: group.categories.map(c => c.id) } }, 'categoryId code title maxScore').sort({ code: 1 });
    const grades = await m.grades.find({ classEnrollmentId, assignmentStatus: 'assigned',
      assessmentId: { $in: assessments.map(a => a._id) }, 'published.publishedAt': { $lte: now },
    }, 'assessmentId published');
    // Follow the snapshot's own evidence. A newer draft may have a different sync attempt.
    const attempts = await m.syncAttempts.find({
      _id: { $in: grades.map(g => g.published.syncAttemptId) },
      status: 'verified', studentCode: actor.user.studentCode,
    }, 'gradeId revision reviewItemId sentScore readScore writtenAt verifiedAt');
    const approvals = await m.reviewItems.find({
      _id: { $in: attempts.map(a => a.reviewItemId) }, decision: 'approved',
    }, 'gradeId revision gradeHistoryId decidedAt decidedBy ownerUserId reviewBatchId score studentCode');
    const global=approvals.filter(a=>a.ownerUserId);
    const owners=global.length?await m.users.find({_id:{$in:global.map(a=>a.ownerUserId)},systemRole:'owner'},'_id'):[];
    const batches=global.length?await m.reviewBatches.find({...term,_id:{$in:global.map(a=>a.reviewBatchId)}},'ownerUserId'):[];
    const proposals = await m.gradeHistory.find({
      _id: { $in: approvals.map(a => a.gradeHistoryId) }, action: 'proposed',
    }, 'gradeId revision score result');
    const averages = await m.averagePublications.find({
      ...term, classEnrollmentId, supersededAt: null, publishedAt: { $lte: now },
      categoryId: { $in: group.categories.filter(c => c.averageVisible).map(c => c.id) },
    }, 'categoryId score maxPoints gradeVersions');

    const categories = group.categories.map(category => {
      const versions = new Map<string, number>();
      const activities = assessments.flatMap(a => {
        if (!a.categoryId.equals(category.id)) return [];
        const grade = grades.find(g => g.assessmentId.equals(a._id));
        if (!grade) return [];
        const p = grade.published;
        const sync = attempts.find(s => s._id.equals(p.syncAttemptId));
        const approval = approvals.find(r => r._id.equals(sync?.reviewItemId));
        const proposal = proposals.find(h => h._id.equals(approval?.gradeHistoryId));
        if (!sync || !approval || !proposal ||
            (approval.ownerUserId ? (approval.decidedBy || approval.score!==p.score || approval.studentCode!==actor.user.studentCode ||
              !owners.some(u=>u._id.equals(approval.ownerUserId)) ||
              !batches.some(b=>b._id.equals(approval.reviewBatchId) && b.ownerUserId?.equals(approval.ownerUserId))) : !approval.decidedBy) ||
            ![sync, approval, proposal].every(row => row.gradeId.equals(grade._id) && row.revision === p.revision) ||
            !(approval.decidedAt <= sync.writtenAt && sync.writtenAt <= sync.verifiedAt && sync.verifiedAt <= p.publishedAt) ||
            !(p.score >= 1 && p.score <= a.maxScore) || (p.result === 'copied' && p.score !== 2) || (p.result === 'notSubmitted' && p.score !== 1) ||
            proposal.result !== p.result || proposal.score !== p.score ||
            sync.sentScore !== p.score || sync.readScore !== p.score) return [];
        versions.set(String(grade._id), p.version);
        return [{ id: a._id, code: a.code, title: a.title, maxScore: a.maxScore,
          score: p.score, result: p.result, publishedAt: p.publishedAt }];
      });
      const active = averages.filter(avg => avg.categoryId.equals(category.id));
      const avg = active[0];
      const visible = category.averageVisible && active.length === 1 && avg.maxPoints === category.maxPoints &&
        avg.score >= 1 && avg.score <= avg.maxPoints && exactVersions(avg.gradeVersions, versions);
      return { code: category.code, maxPoints: category.maxPoints, activities,
        ...(visible ? { average: avg.score } : {}) };
    });
    return { classEnrollmentId: group.classEnrollmentId, periodId: context.selectedPeriodId, categories };
  }
}
