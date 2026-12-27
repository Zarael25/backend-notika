import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { delegated } from '../access/access.service';
import { record } from '../audit/record';
import { defaultSubjectColor } from './schemas/subject.schema';
import type { EditSubject, SubjectInput, SubjectStatus, SubjectView } from './subject.dto';

type Subject = { _id: Types.ObjectId; institutionId: Types.ObjectId; name: string; color?: string;
  active: boolean; revision?: number };
type Change = { subjectId: string; input: EditSubject | SubjectStatus } |
  { subjectId?: undefined; input: SubjectInput };

export function nameKey(name: string) {
  return name.trim().replace(/\s+/g,' ').toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
}

function view(row: Subject): SubjectView {
  return { id:String(row._id), institutionId:String(row.institutionId), name:row.name,
    color:row.color ?? defaultSubjectColor, active:row.active, revision:row.revision ?? 1 };
}

@Injectable()
export class SubjectsService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  private async actor(header:string, institutionId:string, action:string, subjectId?:string) {
    const {user,scope}=await this.auth.authenticate(header);
    const owner=scope.systemRole==='owner';
    const read=action==='subject.list' || action==='subject.read';
    if (user.session.channel!=='web' || (!owner && !(read && scope.systemRole==='assistant'))) {
      await record(this.db,{institutionId,actorUserId:user._id,actorRole:scope.systemRole ?? 'student',
        action,status:'denied',target:subjectId?{collection:'subjects',documentId:subjectId}
          :{collection:'institutions',documentId:institutionId}});
      throw new ForbiddenException();
    }
    return {owner,id:user._id};
  }

  private async school(id:string,session:ClientSession) {
    const school=await this.db.models.institutions.findOne({_id:id,active:true}).session(session);
    if (!school) throw new NotFoundException();
    return school;
  }

  async read(header:string,institutionId:string,subjectId?:string) {
    const actor=await this.actor(header,institutionId,subjectId?'subject.read':'subject.list',subjectId);
    const m=this.db.models;
    return this.db.transaction(async session=>{
      const school=await this.school(institutionId,session);
      const filter:Record<string,unknown>={institutionId,...(subjectId?{subjectId}:{})};
      if (!actor.owner) {
        const member=await m.memberships.findOne({institutionId,userId:actor.id,active:true,roles:'assistant'}).session(session);
        if (!member || !school.settings.activeAcademicYear) throw new NotFoundException();
        filter.academicYear=school.settings.activeAcademicYear;
        filter.grants={$elemMatch:{membershipId:member._id,permissions:{$in:[...delegated]}}};
      }
      const classes=await m.classes.find(filter).select('academicYear subjectId courseIds').lean().session(session);
      const courses=classes.length ? await m.courses.find({institutionId,active:true,
        _id:{$in:classes.flatMap(group=>group.courseIds)}}).select('academicYear').session(session) : [];
      const years=new Map(courses.map(course=>[String(course._id),course.academicYear]));
      const groups=new Map<string,Record<string,string[]>>();
      for (const group of classes) {
        const key=String(group.subjectId);
        for (const id of group.courseIds.map(String)) {
          if (years.get(id)!==group.academicYear) continue;
          const byYear=groups.get(key) ?? {};
          const ids=byYear[group.academicYear] ??= [];
          if (!ids.includes(id)) ids.push(id);
          groups.set(key,byYear);
        }
      }
      const rows=await m.subjects.find({institutionId,...(subjectId?{_id:subjectId}:{}),
        ...(actor.owner?{}:{active:true,_id:{$in:[...groups.keys()]}})}).sort({name:1}).session(session);
      if (subjectId && !rows.length) throw new NotFoundException();
      return rows.map(row=>({...view(row),groups:groups.get(String(row._id)) ?? {}}));
    });
  }

  private indexes?:Promise<unknown>;
  async save(header:string,institutionId:string,{subjectId,input}:Change) {
    const action=!subjectId?'subject.create':'active' in input
      ? input.active?'subject.reactivate':'subject.deactivate':'subject.update';
    const actor=await this.actor(header,institutionId,action,subjectId);
    const m=this.db.models;
    this.indexes??=m.subjects.createIndexes().catch(error=>{this.indexes=undefined;throw error;});
    await this.indexes;
    try {
      return await this.db.transaction(async session=>{
        await this.school(institutionId,session);
        const row=subjectId?await m.subjects.findOne({_id:subjectId,institutionId}).session(session)
          :new m.subjects({institutionId});
        if (!row) throw new NotFoundException();
        if ('revision' in input && input.revision!==(row.revision ?? 1)) throw new ConflictException();
        if ('active' in input) {
          if (row.active && !input.active) {
            const classes=await m.classes.distinct('_id',{institutionId,subjectId}).session(session);
            if (classes.length && await m.classEnrollments.exists({institutionId,classId:{$in:classes},status:'active'}).session(session))
              throw new ConflictException();
          }
          row.active=input.active;
        } else {
          const key=nameKey(input.name);
          if (!key) throw new BadRequestException();
          // Also protect historical subjects that predate the normalized index.
          const old=await m.subjects.find({institutionId,nameKey:{$exists:false},_id:{$ne:row._id}})
            .select('name').session(session);
          if (old.some(item=>nameKey(item.name)===key)) throw new ConflictException();
          row.set({name:input.name,nameKey:key,color:input.color});
        }
        if (!row.isNew && !row.isModified()) return view(row);
        row.revision=row.isNew?1:(row.revision ?? 1)+1;
        await row.save({session});
        await record(this.db,{institutionId,actorUserId:actor.id,actorRole:'owner',action,status:'success',
          target:{collection:'subjects',documentId:row._id}},session);
        return view(row);
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }
}
