import {
  Injectable, UnauthorizedException, ForbiddenException, HttpException,
  ServiceUnavailableException, NotFoundException,
} from '@nestjs/common';
import { record } from '../audit/record';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseService } from '../../database/database.service';
import { hashPassword, matchesPassword } from './password';

type Channel = 'web' | 'mobile';
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const webLifetime = 8 * 60 * 60 * 1000;
const mobileLifetime = 15 * 60 * 1000;
const renewalLimit = 30 * 24 * 60 * 60 * 1000;
const issue = (id:string) => id + '.' + randomBytes(32).toString('hex');

@Injectable()
export class AuthService {
  constructor(private readonly db: DatabaseService) {}

  private readonly attempts = new Map<string, number[]>();
  private running = 0;

  private async limited<T>(key: string, run: () => Promise<T>) {
    const now = Date.now();
    for (const [id, times] of this.attempts) {
      if (times[times.length - 1] <= now - 60000) this.attempts.delete(id);
    }
    const times = (this.attempts.get(key) ?? []).filter(t => t > now - 60000);
    if (times.length >= 10 || this.running >= 2) throw new HttpException('Too many requests', 429);
    this.attempts.set(key, [...times, now]);
    this.running++;
    try { return await run(); } finally { this.running--; }
  }

  private get models() {
    if (this.db.models.users.db.readyState !== 1) throw new ServiceUnavailableException();
    return this.db.models;
  }

  private async scope(user: { id: string; systemRole?: string; studentCode?: string }, channel: Channel) {
    if (channel === 'web') {
      if (!user.systemRole || !['owner', 'assistant'].includes(user.systemRole) || user.studentCode)
        throw new UnauthorizedException();
      return { systemRole: user.systemRole, roles: [user.systemRole], membershipId: undefined };
    }
    if (channel !== 'mobile' || user.systemRole || !user.studentCode) throw new UnauthorizedException();
    const members = await this.models.memberships.find({ userId: user.id, active: true }).limit(2);
    const member = members[0];
    if (members.length !== 1 || member.roles.length !== 1 || member.roles[0] !== 'student' ||
        !await this.models.institutions.exists({ _id: member.institutionId, active: true })) {
      throw new UnauthorizedException();
    }
    return { systemRole: undefined, roles: ['student'], membershipId: member._id };
  }

  login(channel: Channel, identifier: string, password: string) {
    const field = channel === 'web' ? 'username' : 'identityNumber';
    const value = identifier.trim();
    return this.limited(digest(channel + ':' + value), async () => {
      const user = await this.models.users.findOne({ [field]: value, active: true }).select('+passwordHash');
      if (!await matchesPassword(password, user?.passwordHash) || !user) throw new UnauthorizedException();
      const { systemRole, membershipId } = await this.scope(user, channel);
      const token = issue(user.id);
      const mobile = channel === 'mobile';
      const expiresAt = new Date(Date.now() + (mobile ? mobileLifetime : webLifetime));
      const refreshToken = mobile ? 'r.' + issue(user.id) : undefined;
      const refreshExpiresAt = mobile ? new Date(Date.now() + renewalLimit) : undefined;
      const result = await this.models.users.updateOne(
        { _id: user._id, [field]:value, active: true, passwordHash: user.passwordHash, systemRole: systemRole ?? { $exists: false } },
        { $set: { session: { tokenHash: digest(token), channel, systemRole, membershipId, expiresAt,
          transport: mobile ? "bearer" : "cookie", refreshHash: refreshToken && digest(refreshToken), refreshExpiresAt } } },
        { runValidators: true });
      if (!result.matchedCount) throw new UnauthorizedException();
      await record(this.db,{actorUserId:user._id,actorRole:systemRole ?? 'student',action:'login',
        target:{collection:'users',documentId:user._id},status:'success'});
      return { accessToken: token, tokenType: mobile ? 'Bearer' : 'Cookie', channel, expiresAt, refreshToken, refreshExpiresAt };
    });
  }

  async refresh(refreshToken: string) {
    const match = /^r\.([a-f0-9]{24})\.[a-f0-9]{64}$/.exec(refreshToken);
    if (!match) throw new UnauthorizedException();
    const hash = digest(refreshToken);
    const filter = {
      _id: match[1], active: true, systemRole: { $exists: false },
      'session.channel': 'mobile', 'session.transport': 'bearer',
      'session.refreshExpiresAt': { $gt: new Date() },
    };
    const user = await this.models.users.findOne({...filter, 'session.refreshHash': hash}).select('+session');
    if (!user?.session) {
      // A replay of the last consumed credential invalidates its successor.
      await this.models.users.updateOne({...filter,'session.previousRefreshHash':hash},{$unset:{session:1}});
      throw new UnauthorizedException();
    }
    const { membershipId } = await this.scope(user, 'mobile');
    if (!membershipId.equals(user.session.membershipId)) throw new UnauthorizedException();
    const accessToken = issue(user.id);
    const next = 'r.' + issue(user.id);
    const refreshExpiresAt: Date = user.session.refreshExpiresAt;
    const expiresAt = new Date(Math.min(Date.now() + mobileLifetime, refreshExpiresAt.getTime()));
    const result = await this.models.users.updateOne({
      ...filter, 'session.refreshHash': hash, 'session.refreshExpiresAt': { $gt: new Date() },
    }, { $set: {
      'session.tokenHash': digest(accessToken), 'session.expiresAt': expiresAt,
      'session.previousRefreshHash': hash, 'session.refreshHash': digest(next),
    } }, { runValidators: true });
    if (!result.modifiedCount) throw new UnauthorizedException();
    return { accessToken, refreshToken: next, tokenType:'Bearer', channel:'mobile', expiresAt, refreshExpiresAt };
  }

  async authenticate(header?: string) {
    const match = /^(?:Cookie|Bearer) ([a-f0-9]{24}\.[a-f0-9]{64})$/i.exec(header ?? '');
    if (!match) throw new UnauthorizedException();
    const tokenHash = digest(match[1]);
    const web = header?.startsWith('Cookie ');
    const user = await this.models.users.findOne({
      _id: match[1].split('.')[0], active: true, 'session.tokenHash': tokenHash,
      'session.expiresAt': { $gt: new Date() },
      'session.transport': web ? 'cookie' : 'bearer', 'session.channel': web ? 'web' : 'mobile',
    }).select('+session');
    if (!user?.session) throw new UnauthorizedException();
    const scope = await this.scope(user, user.session.channel);
    if (scope.systemRole !== user.session.systemRole ||
        String(scope.membershipId) !== String(user.session.membershipId)) throw new UnauthorizedException();
    return { user, scope, tokenHash };
  }

  async confirmOwner(header:string,ownerId:string,password:string){
    const {user,scope,tokenHash}=await this.authenticate(header);
    if(scope.systemRole!=='owner' || user.session.channel!=='web' || String(user._id)!==ownerId)
      throw new ForbiddenException();
    return this.limited(digest('confirm:'+ownerId),async()=>{
      const owner=await this.models.users.findOne({_id:ownerId,systemRole:'owner',active:true,
        'session.tokenHash':tokenHash,'session.expiresAt':{$gt:new Date()}}).select('+passwordHash');
      if(!await matchesPassword(password,owner?.passwordHash) || !owner)throw new UnauthorizedException();
      return new Date();
    });
  }

  async me(header: string) {
    const { user, scope } = await this.authenticate(header);
    return { displayName: user.profile.displayName, channel: user.session.channel,
      systemRole: scope.systemRole, roles: scope.roles, expiresAt: user.session.expiresAt };
  }

  async logout(header: string) {
    const { user, tokenHash } = await this.authenticate(header);
    const filter={_id:user._id,'session.tokenHash':tokenHash};
    const clear={$unset:{session:1}};
    if(user.session.channel==='mobile' && user.session.pushDeviceId){
      await this.db.transaction(async session=>{
        const result=await this.models.users.updateOne(filter,clear,{session});
        if(result.matchedCount)await this.models.devices.updateMany({userId:user._id,active:true},
          {$set:{active:false,pushEnabled:false},$unset:{pushToken:1}},{session});
      });
    }else await this.models.users.updateOne(filter,clear);
    await record(this.db,{actorUserId:user._id,actorRole:user.systemRole ?? 'student',action:'logout',
      target:{collection:'users',documentId:user._id},status:'success'});
  }

  async setStudentPassword(header: string, studentCode: string, password: string) {
    const { user, scope } = await this.authenticate(header);
    if (user.session.channel !== 'web' || scope.systemRole !== 'owner') {
      await record(this.db,{actorUserId:user._id,actorRole:scope.systemRole ?? 'student',action:'setStudentPassword',
        target:{collection:'users',documentId:user._id},status:'denied'});
      throw new ForbiddenException();
    }
    return this.limited('reset:' + user.id, async () => {
      const target = await this.models.users.findOne({ studentCode, active: true });
      if (!target || target.systemRole || target.username || !target.identityNumber) throw new NotFoundException();
      const memberships = await this.models.memberships.find({ userId: target._id }).limit(2);
      const student = memberships[0];
      if (memberships.length !== 1 || !student.active ||  !await this.models.institutions.exists({ _id: student.institutionId, active: true }) ||
          student.roles.length !== 1 || student.roles[0] !== 'student') throw new NotFoundException();
      const passwordHash = await hashPassword(password);
      await this.db.transaction(async session => {
        const result = await this.models.users.updateOne({ _id: target._id, active: true, studentCode, systemRole: { $exists: false },
          studentRevision:target.studentRevision ?? {$exists:false} },
          { $set: { passwordHash, studentRevision:(target.studentRevision ?? 1)+1 }, $unset: { session: 1 } }, { runValidators: true, session });
        if (!result.matchedCount) throw new NotFoundException();
        await record(this.db,{actorUserId:user._id,actorRole:'owner',action:'setStudentPassword',
          institutionId:student.institutionId,target:{collection:'users',documentId:target._id},status:'success'},session);
      });
    });
  }
}
