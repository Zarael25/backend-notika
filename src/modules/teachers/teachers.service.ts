import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { record } from '../audit/record';
import type { EditTeacher, TeacherName, TeacherStatus, TeacherView } from './teacher.dto';

type Teacher = { _id: Types.ObjectId; institutionId: Types.ObjectId; displayName: string;
  active: boolean; revision?: number };
type Change = { teacherId: string; input: EditTeacher | TeacherStatus } |
  { teacherId?: undefined; input: TeacherName };

function view(row: Teacher): TeacherView {
  return { id: String(row._id), institutionId: String(row.institutionId),
    displayName: row.displayName, active: row.active, revision: row.revision ?? 1 };
}

@Injectable()
export class TeachersService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  private async owner(header: string, institutionId: string, action: string, teacherId?: string) {
    const { user, scope } = await this.auth.authenticate(header);
    if (user.session.channel !== 'web' || scope.systemRole !== 'owner') {
      await record(this.db, { actorUserId: user._id, actorRole: scope.systemRole ?? 'student',
        institutionId, action, status: 'denied', target: teacherId
          ? { collection: 'teachers', documentId: teacherId }
          : { collection: 'institutions', documentId: institutionId } });
      throw new ForbiddenException();
    }
    return user._id;
  }

  private async school(id: string, session: ClientSession) {
    if (!await this.db.models.institutions.exists({ _id: id, active: true }).session(session))
      throw new NotFoundException();
  }

  async read(header: string, institutionId: string, teacherId?: string) {
    await this.owner(header, institutionId, teacherId ? 'teacher.read' : 'teacher.list', teacherId);
    return this.db.transaction(async session => {
      await this.school(institutionId, session);
      const rows = await this.db.models.teachers.find({ institutionId, ...(teacherId ? { _id: teacherId } : {}) })
        .select('institutionId displayName active revision').sort({ displayName: 1, _id: 1 }).session(session);
      if (teacherId && !rows.length) throw new NotFoundException();
      return rows.map(row => view(row));
    });
  }

  async save(header: string, institutionId: string, change: Change) {
    const { teacherId, input } = change;
    const action = !teacherId ? 'teacher.create' : 'active' in input
      ? input.active ? 'teacher.reactivate' : 'teacher.deactivate' : 'teacher.update';
    const actorUserId = await this.owner(header, institutionId, action, teacherId);
    const teachers = this.db.models.teachers;
    return this.db.transaction(async session => {
      await this.school(institutionId, session);
      const teacher = teacherId ? await teachers.findOne({ _id: teacherId, institutionId }).session(session)
        : new teachers({ institutionId, revision: 1 });
      if (!teacher) throw new NotFoundException();
      if ('revision' in input && input.revision !== (teacher.revision ?? 1)) throw new ConflictException();
      const snapshot=()=>({name:teacher.displayName,active:teacher.active,revision:teacher.revision ?? 1});
      const academicBefore=teacher.isNew?undefined:snapshot();
      if ('active' in input) teacher.active = input.active;
      else teacher.displayName = input.displayName;
      if (!teacher.isNew && !teacher.isModified()) return view(teacher);
      if (!teacher.isNew) teacher.revision = (teacher.revision ?? 1) + 1;
      await teacher.save({ session });
      await record(this.db, { institutionId, actorUserId, actorRole: 'owner', action,
        academicBefore, academicAfter:snapshot(),
        target: { collection: 'teachers', documentId: teacher._id }, status: 'success' }, session);
      return view(teacher);
    });
  }
}
