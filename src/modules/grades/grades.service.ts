import { publicationCheck } from './publication-check';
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
    const verified=await publicationCheck(m,term,grades.map(g=>g.published.syncAttemptId),[actor.user.studentCode]);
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
        if(!verified(grade._id,p,a.maxScore,actor.user.studentCode))return [];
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
