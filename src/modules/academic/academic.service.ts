import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { defaultSubjectColor } from '../subjects/schemas/subject.schema';
import { AuthService } from '../auth/auth.service';

type Category = { categoryId: unknown; code: string; name: string; active: boolean;
  maxPoints: number; averageVisible: boolean };
type Term = { periodId: unknown; categories: Category[] };

@Injectable()
export class AcademicService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  async context(header: string, periodId?: string) {
    return this.forStudent(await this.auth.authenticate(header), periodId);
  }

  async forStudent({ user, scope }: Awaited<ReturnType<AuthService['authenticate']>>, periodId?: string) {
    const studentMembershipId = scope.membershipId;
    if (user.session.channel !== 'mobile' || !studentMembershipId || scope.systemRole)
      throw new ForbiddenException();

    const m = this.db.models;
    const member = await m.memberships.findOne({
      _id: studentMembershipId, userId: user._id, roles: 'student', active: true,
    });
    if (!member) throw new ForbiddenException();
    const institution = await m.institutions.findOne({ _id: member.institutionId, active: true });
    if (!institution) throw new ForbiddenException();
    const institutionId = institution._id;
    const academicYear = institution.settings.activeAcademicYear;
    if (!academicYear) throw new ConflictException();
    const year = { institutionId, academicYear };
    const now = new Date();
    const [periods, enrollments, seats] = await Promise.all([
      m.periods.find(year).sort({ ordinal: 1 }),
      m.enrollments.find({ studentMembershipId, status: 'active' }),
      m.classEnrollments.find({ ...year, studentMembershipId, status: 'active',
        startsAt: { $lte: now }, $or: [{ endsAt: null }, { endsAt: { $gt: now } }] }),
    ]);

    const current = periods.filter(p => p.isCurrent);
    if (current.length !== 1 || periods.length !== 3 || periods.some((p,i) => p.ordinal !== i+1))
      throw new ConflictException();
    const selected = periodId ? periods.find(p => p._id.equals(periodId)) : current[0];
    if (!selected || selected.ordinal > current[0].ordinal) throw new ForbiddenException();

    // Resolve only the student's own seats, never all subjects offered to a parallel.
    const [courses, groups] = await Promise.all([
      m.courses.find({ ...year, active: true, _id: { $in: enrollments.map(e => e.courseId) } }),
      m.classes.find({ ...year, _id: { $in: seats.map(s => s.classId) } }),
    ]);
    const subjects = await m.subjects.find({ institutionId, active: true,
      _id: { $in: groups.map(g => g.subjectId) } });
    const blocks = new Set<string>();
    const registrations = enrollments.flatMap(enrollment => {
      const course = courses.find(c => c._id.equals(enrollment.courseId));
      if (!course) return [];
      const classes = seats.flatMap(seat => {
        if (!seat.enrollmentId.equals(enrollment._id)) return [];
        const group = groups.find(g => g._id.equals(seat.classId));
        if (!group || !group.courseIds.some((id: unknown) => course._id.equals(String(id))) ||
            group.specialtyBlockCode !== seat.specialtyBlockCode) return [];
        const subject = subjects.find(s => s._id.equals(group.subjectId));
        if (!subject) return [];
        const block = group.specialtyBlockCode;
        if (block && blocks.has(block)) throw new ConflictException();
        if (block) blocks.add(block);
        const term = group.gradingTerms.find((t: Term) => selected._id.equals(String(t.periodId))) as Term | undefined;
        if (!term) throw new ConflictException();
        return [{
          classEnrollmentId: seat._id, classId: group._id,
          subject: { id: subject._id, name: subject.name, color: subject.color ?? defaultSubjectColor }, specialtyBlockCode: block,
          categories: term.categories.filter(c => c.active).map(c => ({
            id: c.categoryId, code: c.code, name: c.name, maxPoints: c.maxPoints,
            averageVisible: c.averageVisible === true,
          })),
        }];
      });
      return [{ enrollmentId: enrollment._id, course: { id: course._id, level: course.level,
        grade: course.grade, section: course.section, shift: course.shift }, classes }];
    });
    return {
      institution: { id: institutionId, name: institution.name, timeZone: institution.settings.timeZone },
      academicYear, currentPeriodId: current[0]._id, selectedPeriodId: selected._id,
      periods: periods.map(p => ({ id: p._id, ordinal: p.ordinal, available: p.ordinal <= current[0].ordinal })),
      enrollments: registrations,
    };
  }
}
