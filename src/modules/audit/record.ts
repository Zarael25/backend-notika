import { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';

type Id = string | Types.ObjectId;
export interface Event {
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
