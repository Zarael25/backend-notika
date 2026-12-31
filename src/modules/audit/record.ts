import { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';

type Id = string | Types.ObjectId;
export type CourseState = { level: string; grade: number; section: string; shift: string; active: boolean };

export type AcademicState = {
  revision:number;
  name?:string;
  color?:string;
  active?:boolean;
  subjectId?:Id;
  teacherId?:Id;
  courseIds?:Id[];
  terms?:{practice:number;exam:number}[];
  blocks?:{code:string;name:string;subjectIds:Id[]}[];
};

export interface Event {
  academicBefore?:AcademicState;
  academicAfter?:AcademicState;
  academicYear?: number;
  ordinal?: number;
  affectedCount?: number;
  courseBefore?: CourseState;
  courseAfter?: CourseState;
  institutionId?: Id;
  classId?: Id;
  actorUserId: Id;
  actorRole: string;
  action: string;
  target: { collection: string; documentId: Id };
  status: 'success' | 'failed' | 'denied';
  permissions?: string[];
}

export async function record(db: DatabaseService, event: Event, session?: ClientSession) {
  const entry = new db.models.auditEvents({ ...event, createdAt: new Date() });
  await entry.save(session ? { session } : {});
}
