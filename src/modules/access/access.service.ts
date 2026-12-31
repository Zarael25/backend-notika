import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { Event, record } from '../audit/record';

export const delegated = ['compareGrades', 'prepareAdjustments'] as const;
export const actions = [...delegated, 'approveGrades', 'syncGrades', 'publishAverages',
  'sendNotifications', 'manageGrants', 'readOwnGrades'] as const;
type Action = typeof actions[number];
type Principal = Awaited<ReturnType<AuthService['authenticate']>>;

@Injectable()
export class AccessService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  private async enrolled(classId: string, memberId: string, seatId: string) {
    const m = this.db.models;
    const seat = await m.classEnrollments.findOne({
      _id: seatId, classId, status: 'active', studentMembershipId: memberId,
      startsAt: { $lte: new Date() }, $or: [{ endsAt: null }, { endsAt: { $gt: new Date() } }],
    });
    if (!seat) return false;
    const enrollment = await m.enrollments.findOne({
      _id: seat.enrollmentId, studentMembershipId: memberId, status: 'active',
    });
    if (!enrollment) return false;
    const common = { institutionId: seat.institutionId, academicYear: seat.academicYear };
    return Boolean(await m.classes.exists({ _id: classId, courseIds: enrollment.courseId, ...common }) &&
      await m.courses.exists({ _id: enrollment.courseId, ...common, active: true }) &&
      await m.memberships.exists({ _id: memberId, institutionId: seat.institutionId, active: true, roles: 'student' }));
  }

  private async allows(actor: Principal, group: any, action: Action, seatId?: string) {
    const { user, scope } = actor;
    const m = this.db.models;
    if (!group || !actions.includes(action) ||
        !await m.institutions.exists({ _id: group.institutionId, active: true })) return false;
    if (action === 'readOwnGrades') {
      return user.session.channel === 'mobile' && !!scope.membershipId && !!seatId &&
        this.enrolled(group.id, scope.membershipId, seatId);
    }
    if (user.session.channel !== 'web' || seatId) return false;
    if (scope.systemRole === 'owner') return true;
    if (scope.systemRole !== 'assistant' || !delegated.some(p => p === action)) return false;
    const annual={institutionId:group.institutionId,academicYear:group.academicYear};
    if (!await m.institutions.exists({_id:group.institutionId,active:true,'settings.activeAcademicYear':group.academicYear}) ||
        !await m.subjects.exists({_id:group.subjectId,institutionId:group.institutionId,active:true}) ||
        !await m.courses.exists({...annual,_id:{$in:group.courseIds},active:true})) return false;
    const member = await m.memberships.findOne({
      userId: user._id, institutionId: group.institutionId, roles: 'assistant', active: true,
    });
    return !!member && group.grants.some((g: any) =>
      g.membershipId.equals(member._id) && g.permissions.includes(action));
  }

  // Call for each operation. A previous check never grants a lasting capability.
  async authorize(header: string, classId: string, action: Action, seatId?: string) {
    const actor = await this.auth.authenticate(header);
    const group = await this.db.models.classes.findById(classId);
    const allowed = await this.allows(actor, group, action, seatId);
    const event: Event = {
      actorUserId: actor.user._id, actorRole: actor.scope.systemRole ?? 'student',
      institutionId: group?.institutionId, academicYear:group?.academicYear, classId,
      action: 'access.' + action,
      target: seatId ? { collection: 'classEnrollments', documentId: seatId }
        : { collection: 'classes', documentId: classId },
      status: allowed ? 'success' : 'denied',
    };
    await record(this.db, event);
    if (!allowed) throw new ForbiddenException();
    return { group, actor, event };
  }

  async setGrant(header: string, classId: string, membershipId: string, permissions: string[]) {
    const { group, actor, event } = await this.authorize(header,classId,'manageGrants');
    const m = this.db.models;
    const grants = group.grants.filter((g: any) => !g.membershipId.equals(membershipId));
    if (permissions.length) {
      const member = await m.memberships.findOne({
        _id:membershipId, institutionId:group.institutionId, active:true, roles:'assistant',
      });
      if (!member || !await m.users.exists({ _id:member.userId, active:true, systemRole:'assistant' }))
        throw new NotFoundException();
      grants.push({ membershipId, permissions, grantedByUserId:actor.user._id, grantedAt:new Date() });
    } else if (grants.length === group.grants.length) throw new NotFoundException();

    await this.db.transaction(async session => {
      const result = await m.classes.updateOne({ _id: group._id, revision: group.revision },
        { $set: { grants }, $inc: { revision: 1 } }, { runValidators:true, session });
      if (!result.modifiedCount) throw new ConflictException();
      await record(this.db, { ...event, action: permissions.length ? 'setGrant' : 'revokeGrant',
        target:{ collection:'memberships', documentId: membershipId }, permissions },session);
    });
  }

  async recent(header: string) {
    const { user, scope } = await this.auth.authenticate(header);
    if (user.session.channel !== 'web' || scope.systemRole !== 'owner') {
      await record(this.db, {actorUserId:user._id, actorRole:scope.systemRole ?? 'student',
        action:'readAudit', status:'denied', target:{collection:'users', documentId:user._id}});
      throw new ForbiddenException();
    }
    return this.db.models.auditEvents.find({actorRole:{$in:['owner','assistant']}})
      .select('actorUserId actorRole action status target createdAt classId institutionId permissions academicYear ordinal affectedCount courseBefore courseAfter academicBefore academicAfter')
      .sort({createdAt:-1,_id:-1}).limit(50).lean();
  }
}
