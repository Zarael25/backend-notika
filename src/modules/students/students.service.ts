import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { record } from '../audit/record';
import { hashPassword } from '../auth/password';
import { AuthService } from '../auth/auth.service';
import { compareStudents } from '../users/student-order';
import { prepareNewStudent } from '../users/student-record';
import type { UnlinkClassroom, CreateStudent, EditStudent, IdentityResult, StudentPath, StudentStatus, StudentSummary, StudentView } from './student.dto';

type Student = {
  _id: Types.ObjectId;
  studentCode: string;
  studentRevision?: number;
  classroomUserId?: string;
  active: boolean;
  identityNumber: string;
  profile: {displayName:string; hasSingleSurname?:boolean; email?:string; mobilePhone?:string};
};

function summary(user:Student): StudentSummary {
  return {classroomLinked:!!user.classroomUserId,id:String(user._id),studentCode:user.studentCode,displayName:user.profile.displayName,
    hasSingleSurname:user.profile.hasSingleSurname===true,active:user.active,revision:user.studentRevision ?? 1};
}

function view(user:Student): StudentView {
  return {...summary(user),classroomUserId:user.classroomUserId,identityNumber:user.identityNumber,
    email:user.profile.email,mobilePhone:user.profile.mobilePhone};
}

const studentFilter = {studentCode:{$exists:true},systemRole:{$exists:false},username:{$exists:false}};

export async function createStudent(m:DatabaseService['models'],session:ClientSession,id:string,input:CreateStudent) {
  const {account}=prepareNewStudent(input);
  if (await m.users.exists({identityNumber:account.identityNumber}).session(session)) throw new ConflictException();
  const user=new m.users({...account,studentCode:'EST-'+randomInt(100000000,1000000000),
    passwordHash:await hashPassword(account.identityNumber),studentRevision:1,preferences:{theme:'system'}});
  await user.save({session});
  await new m.memberships({institutionId:id,userId:user._id,roles:['student'],active:true}).save({session});
  return user;
}

@Injectable()
export class StudentsService {
  constructor(private readonly db:DatabaseService, private readonly auth:AuthService) {}

  private async run<T extends StudentSummary | StudentSummary[] | IdentityResult>(header:string,id:string,action:string,studentId:string|undefined,
    work:(session:ClientSession)=>Promise<T>) {
    const {user,scope}=await this.auth.authenticate(header);
    const target=studentId ? {collection:'users',documentId:studentId} : {collection:'institutions',documentId:id};
    const event={actorUserId:user._id,actorRole:scope.systemRole ?? 'student',institutionId:id,action,target};
    if (user.session.channel!=='web' || scope.systemRole!=='owner') {
      await record(this.db,{...event,status:'denied'});
      throw new ForbiddenException();
    }
    for (let attempt=0;;attempt++) {
      try {
        return await this.db.transaction(async session=>{
          if (!await this.db.models.institutions.exists({_id:id,active:true}).session(session))
            throw new NotFoundException();
          const result=await work(session);
          const created=action==='student.create' && 'id' in result ? String(result.id) : undefined;
          await record(this.db,{...event,status:'success',
            target:created ? {collection:'users',documentId:created} : target},session);
          return result;
        });
      } catch (error) {
        const duplicate=error as {code?:number;keyPattern?:Record<string,number>};
        if (duplicate.code!==11000) throw error;
        // A code collision requires a fresh transaction. Never retry a duplicate identity.
        if (action==='student.create' && duplicate.keyPattern?.studentCode && attempt<4) continue;
        throw new ConflictException();
      }
    }
  }

  list(header:string,id:string) {
    return this.run(header,id,'student.list',undefined,async session=>{
      const m=this.db.models;
      const members=await m.memberships.find({institutionId:id,roles:['student'],active:true})
        .select('userId').session(session);
      const users=await m.users.find({...studentFilter,_id:{$in:members.map(x=>x.userId)}})
        .select('studentCode studentRevision classroomUserId active profile.displayName profile.hasSingleSurname').session(session);
      return users.map(summary).sort(compareStudents);
    });
  }

  private async find(path:StudentPath,session:ClientSession) {
    const m=this.db.models;
    if (!await m.memberships.exists({institutionId:path.id,userId:path.studentId,roles:['student'],active:true})
      .session(session)) throw new NotFoundException();
    const user=await m.users.findOne({_id:path.studentId,...studentFilter})
      .select('+profile.email +profile.mobilePhone').session(session);
    if (!user) throw new NotFoundException();
    return user;
  }

  detail(header:string,path:StudentPath) {
    return this.run(header,path.id,'student.read',path.studentId,async session=>view(await this.find(path,session)));
  }

  check(header:string,id:string,identityNumber:string) {
    return this.run(header,id,'student.check',undefined,async session=>{
      const m=this.db.models;
      const user=await m.users.findOne({identityNumber:identityNumber.trim()})
        .select('studentCode systemRole username').session(session);
      if (!user) return {taken:false};
      if (user.studentCode && !user.systemRole && !user.username &&
          await m.memberships.exists({institutionId:id,userId:user._id,roles:['student'],active:true}).session(session))
        return {taken:true,studentId:String(user._id)};
      return {taken:true};
    });
  }

  create(header:string,id:string,input:CreateStudent) {
    return this.run(header,id,'student.create',undefined,async session=>{
      const user=await createStudent(this.db.models,session,id,input);
      return view(user);
    });
  }

  unlinkClassroom(header:string,path:StudentPath,input:UnlinkClassroom) {
    return this.run(header,path.id,'student.unlinkClassroom',path.studentId,async session=>{
      const user=await this.find(path,session);
      if (input.confirmed!==true || !user.classroomUserId || user.classroomUserId!==input.classroomUserId ||
          (user.studentRevision ?? 1)!==input.revision) throw new ConflictException();
      user.classroomUserId=undefined;
      user.studentRevision=input.revision+1;
      await user.save({session});
      return summary(user);
    });
  }

  private changeAccess(header:string,path:StudentPath,revision:number,change:{active:boolean}|{password:string}) {
    const action='password' in change ? 'student.password' :
      change.active ? 'student.reactivate' : 'student.deactivate';
    return this.run(header,path.id,action,path.studentId,async session=>{
      const user=await this.find(path,session);
      if ((user.studentRevision ?? 1)!==revision) throw new ConflictException();
      if ('password' in change) {
        if (!user.active) throw new ConflictException();
        user.passwordHash=await hashPassword(change.password);
      } else {
        if (user.active===change.active) return summary(user);
        user.active=change.active;
      }
      // session is excluded from reads. Explicitly unset it even on a projected document.
      user.set('session',undefined);
      user.markModified('session');
      user.studentRevision=revision+1;
      await user.save({session});
      return summary(user);
    });
  }

  status(header:string,path:StudentPath,input:StudentStatus) {
    return this.changeAccess(header,path,input.revision,{active:input.active});
  }

  password(header:string,path:StudentPath,revision:number,password:string) {
    return this.changeAccess(header,path,revision,{password});
  }

  edit(header:string,path:StudentPath,input:EditStudent) {
    return this.run(header,path.id,'student.update',path.studentId,async session=>{
      const user=await this.find(path,session);
      const before=view(user);
      if (before.revision!==input.revision) throw new ConflictException();
      const fields=['identityNumber','displayName','hasSingleSurname','email','mobilePhone'] as const;
      if (!fields.some(field=>input[field]!==undefined)) throw new BadRequestException();
      const {account}=prepareNewStudent({
        identityNumber:input.identityNumber ?? before.identityNumber,
        displayName:input.displayName ?? before.displayName,
        hasSingleSurname:input.hasSingleSurname ?? before.hasSingleSurname,
        email:input.email ?? before.email,mobilePhone:input.mobilePhone ?? before.mobilePhone,
      });
      user.identityNumber=account.identityNumber;
      user.profile.displayName=account.profile.displayName;
      if (input.hasSingleSurname!==undefined) user.profile.hasSingleSurname=account.profile.hasSingleSurname;
      if (input.email!==undefined) user.profile.email=account.profile.email;
      if (input.mobilePhone!==undefined) user.profile.mobilePhone=account.profile.mobilePhone;
      if (!user.isModified()) return before;
      user.studentRevision=before.revision+1;
      await user.save({session});
      return view(user);
    });
  }
}
