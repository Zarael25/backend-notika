import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsIn, IsOptional, IsString, IsInt, IsMongoId, IsObject, Min, ValidateNested } from 'class-validator';
import type { ClientSession } from 'mongoose';
import type { DatabaseService } from '../../database/database.service';
import { CreateStudent } from '../students/student.dto';
import { prepareNewStudent } from '../users/student-record';

class PreviewRow extends CreateStudent {
  @ApiProperty() @IsInt() @Min(3) row!:number;
}

export class ConfirmInput extends PreviewRow {
  @ApiProperty() @IsMongoId() courseId!:string;
  @ApiProperty() @Equals(true) confirmed!:boolean;
  @ApiProperty({enum:['new','existing','transfer']}) @IsIn(['new','existing','transfer'])
  action!:'new'|'existing'|'transfer';
  @ApiPropertyOptional() @IsOptional() @IsString() studentCode?:string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) revision?:number;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() fromCourseId?:string;
  @ApiPropertyOptional() @IsOptional() @Equals(true) confirmTransfer?:boolean;
}

export class ConfirmResult {
  @ApiProperty() row!:number;
  @ApiProperty() courseId!:string;
  @ApiProperty() studentCode!:string;
  @ApiProperty() action!:string;
}

export class PreviewInput {
  @ApiProperty() @IsMongoId() courseId!:string;
  @ApiProperty({type:[PreviewRow],maxItems:100})
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>PreviewRow) rows!:PreviewRow[];
}

const statuses=['new','existing','enrolled','transfer','conflict','invalid'] as const;
class Result {
  @ApiPropertyOptional() revision?:number;
  @ApiProperty() row!:number;
  @ApiProperty({enum:statuses}) status!:typeof statuses[number];
  @ApiPropertyOptional() studentCode?:string;
  @ApiPropertyOptional() fromCourseId?:string;
  @ApiPropertyOptional({type:[String]}) differences?:string[];
}
export class PreviewResult {
  @ApiProperty() institutionId!:string;
  @ApiProperty() academicYear!:number;
  @ApiProperty() courseId!:string;
  @ApiProperty({type:[Result]}) results!:Result[];
}

export async function previewRows(m:DatabaseService['models'],session:ClientSession,
  scope:{institutionId:string;academicYear:number},input:PreviewInput):Promise<PreviewResult> {
  const courseId=input.courseId.toLowerCase();
  const courses=await m.courses.find(scope).select('active').session(session);
  if (!courses.some(c=>String(c._id)===courseId && c.active)) throw new NotFoundException();
  const numbers=input.rows.map(row=>row.identityNumber.trim());
  if (new Set(numbers).size!==numbers.length || new Set(input.rows.map(r=>r.row)).size!==input.rows.length)
    throw new BadRequestException();
  // Check uniqueness globally, but only compare profiles authorized in this institution.
  const matches=await m.users.find({identityNumber:{$in:numbers}}).select('identityNumber').session(session);
  const byNumber=new Map(matches.map(u=>[u.identityNumber,String(u._id)]));
  const members=await m.memberships.find({institutionId:scope.institutionId,roles:['student'],active:true,
    userId:{$in:matches.map(u=>u._id)}}).select('userId enrollmentRevision').session(session);
  const users=await m.users.find({_id:{$in:members.map(x=>x.userId)},studentCode:{$exists:true},
    systemRole:{$exists:false},username:{$exists:false}})
    .select('profile.displayName profile.hasSingleSurname +profile.email +profile.mobilePhone studentCode active').session(session);
  const profiles=new Map(users.map(u=>[String(u._id),u]));
  const memberships=new Map(members.map(x=>[String(x.userId),x]));
  const seats=await m.enrollments.find({studentMembershipId:{$in:members.map(x=>x._id)},
    courseId:{$in:courses.map(c=>c._id)}}).select('studentMembershipId status courseId').session(session);
  const byMember=new Map<string,typeof seats>();
  for (const seat of seats) {
    const key=String(seat.studentMembershipId);
    if (!byMember.has(key)) byMember.set(key,[]);
    byMember.get(key)!.push(seat);
  }
  const results=input.rows.map((entry):Result=>{
    const {row}=entry;
    let account;
    try { account=prepareNewStudent(entry).account; }
    catch (error) {
      if (error instanceof BadRequestException) return {row,status:'invalid'};
      throw error;
    }
    const id=byNumber.get(account.identityNumber);
    if (!id) return {row,status:'new'};
    const user=profiles.get(id),member=memberships.get(id);
    if (!user || !member) return {row,status:'conflict'};
    const history=byMember.get(String(member._id)) ?? [];
    const active=history.filter(e=>e.status==='active');
    const destination=history.find(e=>String(e.courseId)===courseId);
    if (active.length>1 || (destination && destination.status!=='active' &&
        !(destination.status==='transferred' && active.length===1))) return {row,status:'conflict'};
    const differences:string[]=[];
    const profile=account.profile;
    if (profile.displayName!==user.profile.displayName) differences.push('displayName');
    if (profile.hasSingleSurname!==(user.profile.hasSingleSurname===true)) differences.push('hasSingleSurname');
    if (account.active!==user.active) differences.push('active');
    if (profile.email && profile.email!==user.profile.email) differences.push('email');
    if (profile.mobilePhone && profile.mobilePhone!==user.profile.mobilePhone) differences.push('mobilePhone');
    const common={row,revision:member.enrollmentRevision ?? 0,studentCode:user.studentCode,differences};
    if (!active.length) return {...common,status:'existing'};
    const fromCourseId=String(active[0].courseId);
    return fromCourseId===courseId ? {...common,status:'enrolled'} : {...common,status:'transfer',fromCourseId};
  });
  return {...scope,courseId,results};
}
