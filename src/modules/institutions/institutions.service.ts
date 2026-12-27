import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types, type HydratedDocument } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { record } from '../audit/record';
import { CreateInstitution } from './institution.dto';

type School = HydratedDocument<CreateInstitution & {
  settings:{activeAcademicYear?:number}; revision?:number;
}>;

function view(item:School) {
  const { name, sie, department, town, address, logo, active } = item;
  return { id:String(item._id), name, sie, department, town, address, logo, active,
    revision:item.revision ?? 0, academicYear:item.settings.activeAcademicYear ?? null };
}

@Injectable()
export class InstitutionsService {
  constructor(private readonly db:DatabaseService, private readonly auth:AuthService) {}

  private async web(header:string) {
    const {user,scope} = await this.auth.authenticate(header);
    if (user.session.channel !== 'web' || (scope.systemRole !== 'owner' && scope.systemRole !== 'assistant'))
      throw new ForbiddenException();
    return {userId:user._id, owner:scope.systemRole === 'owner'};
  }

  async list(header:string, id?:string) {
    const actor = await this.web(header);
    const m = this.db.models;
    const filter:Record<string,unknown> = id ? {_id:id} : {};
    let delegated: { institutionId:Types.ObjectId; membershipId:Types.ObjectId }[] = [];
    if (!actor.owner) {
      const members = await m.memberships.find({userId:actor.userId,active:true,roles:'assistant'});
      delegated = members.map(row=>({institutionId:row.institutionId,membershipId:row._id}));
      filter.active = true;
      filter._id = { $in:delegated.filter(x=>!id || x.institutionId.equals(id)).map(x=>x.institutionId) };
    }
    const schools = await m.institutions.find(filter).sort({name:1,_id:1});
    const result = [];
    for (const school of schools) {
      const info = view(school);
      const scope = {institutionId:school._id,academicYear:info.academicYear};
      let courses = 0, students = 0;
      if (!actor.owner) {
        if (!info.academicYear) continue;
        const membershipId = delegated.find(x=>x.institutionId.equals(school._id))?.membershipId;
        if (!membershipId) continue;
        const groups = await m.classes.find({...scope,grants:{$elemMatch:{membershipId,
          permissions:{$in:['compareGrades','prepareAdjustments']}}}},'courseIds');
        if (!groups.length) continue;
        courses = await m.courses.countDocuments({...scope,active:true,_id:{$in:groups.flatMap(g=>g.courseIds)}});
        const now = new Date();
        students = (await m.classEnrollments.distinct('studentMembershipId',{...scope,
          classId:{$in:groups.map(g=>g._id)},status:'active',startsAt:{$lte:now},
          $or:[{endsAt:null},{endsAt:{$gt:now}}]})).length;
      } else if (info.academicYear) {
        const ids = await m.courses.distinct('_id',{...scope,active:true});
        courses = ids.length;
        students = (await m.enrollments.distinct('studentMembershipId',{courseId:{$in:ids},status:'active'})).length;
      }
      result.push({...info,courses,students});
    }
    if (id && !result.length) throw new NotFoundException();
    return result;
  }

  private indexes?:Promise<unknown>;
  async ensureIndexes() {
    this.indexes ??= this.db.models.institutions.createIndexes().catch(error=>{
      this.indexes=undefined;
      throw error;
    });
    await this.indexes;
  }

  async save(header:string, body:CreateInstitution, target?:{id:string; revision:number}) {
    const actor = await this.web(header);
    if (!actor.owner) throw new ForbiddenException();
    if (target && body.active === undefined) throw new BadRequestException();
    const schools = this.db.models.institutions;
    // Prepare the partial unique SIE index before the first write, outside the transaction.
    await this.ensureIndexes();
    const {name,sie,department,town,address,logo} = body;
    const fields = {name,sie,department,town,address,logo,active:body.active ?? true};
    try {
      return await this.db.transaction(async session=>{
        let school;
        if (target) {
          const changes = Object.entries(fields);
          const revision = target.revision === 0 ? { $exists:false } : target.revision;
          school = await schools.findOneAndUpdate({_id:target.id,revision},{
            $set:Object.fromEntries(changes.filter(([,value])=>value!==undefined)),
            $unset:Object.fromEntries(changes.filter(([,value])=>value===undefined).map(([key])=>[key,1])),
            $inc:{revision:1},
          },{session,returnDocument:'after',runValidators:true});
          if (!school) {
            if (!await schools.exists({_id:target.id}).session(session)) throw new NotFoundException();
            throw new ConflictException();
          }
        } else {
          school = new schools({...fields,revision:1,settings:{
            timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false,
          }});
          await school.save({session});
        }
        await record(this.db,{actorUserId:actor.userId,actorRole:'owner',institutionId:school._id,
          action:target?'institution.update':'institution.create',status:'success',
          target:{collection:'institutions',documentId:school._id}},session);
        return view(school);
      });
    } catch (error) {
      if ((error as {code?:number}).code === 11000) throw new ConflictException();
      throw error;
    }
  }
}

