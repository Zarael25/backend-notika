import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ClientSession } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { record } from '../audit/record';

type Period = { _id: unknown; academicYear: number; ordinal: number; isCurrent: boolean };
type Change = { academicYear:number; ordinal:number; revision:number };

export function calendar(rows:Period[], current:number | null, revision:number) {
  const grouped = new Map<number,Period[]>();
  for (const row of rows) {
    const list = grouped.get(row.academicYear) ?? [];
    list.push(row);
    grouped.set(row.academicYear,list);
  }
  if (current === null ? grouped.size !== 0 : !grouped.has(current)) throw new ConflictException();
  const years = [...grouped].sort(([a],[b])=>b-a).map(([academicYear,periods])=>{
    periods.sort((a,b)=>a.ordinal-b.ordinal);
    const selected = periods.filter(p=>p.isCurrent);
    if (selected.length !== 1 || periods.length !== 3 || periods.some((p,i)=>p.ordinal!==i+1))
      throw new ConflictException();
    const active = academicYear === current;
    const ordinal = selected[0].ordinal;
    return { academicYear, active, selectedTerm:ordinal,
      periods:periods.map(p=>({id:String(p._id),ordinal:p.ordinal,
        isCurrent:active && p.isCurrent, available:active && p.ordinal<=ordinal})) };
  });
  return {activeAcademicYear:current,revision,years};
}

@Injectable()
export class PeriodsService {
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService) {}

  private async actor(header:string,write:boolean) {
    const {user,scope}=await this.auth.authenticate(header);
    if (user.session.channel!=='web' || (scope.systemRole!=='owner' && (write || scope.systemRole!=='assistant')))
      throw new ForbiddenException();
    return {id:user._id,owner:scope.systemRole==='owner'};
  }

  private async read(institutionId:string,session:ClientSession,assistantId?:unknown) {
    const m=this.db.models;
    const school=await m.institutions.findOne({_id:institutionId,active:true}).session(session);
    if (!school) throw new NotFoundException();
    const current=school.settings.activeAcademicYear ?? null;
    if (assistantId) {
      const member=await m.memberships.findOne({institutionId,userId:assistantId,active:true,roles:'assistant'}).session(session);
      if (!current || !member || !await m.classes.exists({institutionId,academicYear:current,
        grants:{$elemMatch:{membershipId:member._id,permissions:{$in:['compareGrades','prepareAdjustments']}}}}).session(session))
        throw new NotFoundException();
    }
    const rows=await m.periods.find({institutionId,...(assistantId ? {academicYear:current} : {})}).session(session);
    return calendar(rows.map(p=>({_id:p._id,academicYear:p.academicYear,ordinal:p.ordinal,isCurrent:p.isCurrent})),
      current,school.revision ?? 0);
  }

  async list(header:string,id:string,year?:number) {
    const actor=await this.actor(header,false);
    const result=await this.db.transaction(session=>this.read(id,session,actor.owner?undefined:actor.id));
    if (year===undefined) return result;
    const selected=result.years.find(item=>item.academicYear===year);
    if (!selected) throw new NotFoundException();
    return selected;
  }

  private indexes?:Promise<unknown>;
  async ensureIndexes() {
    this.indexes ??= this.db.models.periods.createIndexes().catch(error=>{this.indexes=undefined;throw error;});
    await this.indexes;
  }

  async save(header:string,institutionId:string,academicYear:number,change?:Change) {
    const actor=await this.actor(header,true);
    const m=this.db.models;
    await this.ensureIndexes();
    try {
      return await this.db.transaction(async session=>{
        const previous=await this.read(institutionId,session);
        const year=previous.years.find(y=>y.academicYear===academicYear);
        if (change) {
          if (!year) throw new NotFoundException();
          if (previous.revision!==change.revision) throw new ConflictException();
          if (year.active && year.selectedTerm===change.ordinal) return previous;
          if (year.selectedTerm!==change.ordinal) {
            const filter={institutionId,academicYear};
            const off=await m.periods.updateOne({...filter,isCurrent:true},{$set:{isCurrent:false}},{session});
            const on=await m.periods.updateOne({...filter,ordinal:change.ordinal},{$set:{isCurrent:true}},{session});
            if (off.modifiedCount!==1 || on.modifiedCount!==1) throw new ConflictException();
          }
        } else {
          if (year) throw new ConflictException();
          await m.periods.insertMany([1,2,3].map(ordinal=>({
            institutionId,academicYear,ordinal,isCurrent:ordinal===1,
          })),{session,ordered:true});
        }
        // Serialize changes to this institution and preserve the active year on later registrations.
        const activate=change || previous.activeAcademicYear===null;
        const write=await m.institutions.updateOne({_id:institutionId,active:true,
          revision:previous.revision || {$exists:false}},{
          $inc:{revision:1},...(activate?{$set:{'settings.activeAcademicYear':academicYear}}:{}),
        },{session,runValidators:true});
        if (write.modifiedCount!==1) throw new ConflictException();
        const result=await this.read(institutionId,session);
        const selected=result.years.find(y=>y.academicYear===academicYear)!;
        await record(this.db,{actorUserId:actor.id,actorRole:'owner',institutionId,
          action:change?'period.activate':'academicYear.create',status:'success',
          target:{collection:'periods',documentId:selected.periods[selected.selectedTerm-1].id}},session);
        return result;
      });
    } catch (error) {
      if ((error as {code?:number}).code===11000) throw new ConflictException();
      throw error;
    }
  }
}
