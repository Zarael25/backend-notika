import { CoursePath, CoursesPath } from '../courses/course.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ValidateIf, IsBoolean, IsString, Matches, MaxLength, Equals, IsIn, ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsMongoId, IsObject, Min, ValidateNested } from 'class-validator';

export class TeacherClassesPath extends CoursesPath {
  @ApiProperty() @IsMongoId() teacherId!:string;
}

export class SubjectClassesPath extends CoursesPath {
  @ApiProperty() @IsMongoId() subjectId!:string;
}

export class AnnualLimitsInput {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty() @IsInt() @Min(0) revision!:number;
  @ApiProperty({example:40}) @IsInt() @Min(1) practice!:number;
  @ApiProperty({example:45}) @IsInt() @Min(1) exam!:number;
}

export class ClassInput {
  @ApiProperty() @IsMongoId() subjectId!:string;
  @ApiProperty() @IsMongoId() teacherId!:string;
  @ApiProperty({type:[String]}) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsMongoId({each:true})
  courseIds!:string[];
}

export class ClassView {
  @ApiProperty() id!:string;
  @ApiProperty() institutionId!:string;
  @ApiPropertyOptional() subjectName?:string;
  @ApiPropertyOptional() subjectColor?:string;
  @ApiPropertyOptional() subjectActive?:boolean;
  @ApiPropertyOptional({type:String,nullable:true}) teacherName?:string|null;
  @ApiProperty() academicYear!:number;
  @ApiProperty() subjectId!:string;
  @ApiProperty({type:String,nullable:true}) teacherId!:string|null;
  @ApiProperty({type:[String]}) courseIds!:string[];
}

export class RosterPath extends CoursePath {
  @ApiProperty() @IsMongoId() classId!:string;
}

export class RegistrationStudent {
  @ApiProperty() @IsMongoId() enrollmentId!:string;
  @ApiProperty() @Min(0) @IsInt() revision!:number;
}

export class GroupRegistration {
  @ApiProperty({type:[RegistrationStudent],maxItems:100})
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>RegistrationStudent)
  @ArrayUnique((item:RegistrationStudent)=>String(item?.enrollmentId).toLowerCase())
  students!:RegistrationStudent[];
  @ApiProperty() @Equals(true) confirmed!:boolean;
}

export class RegistrationInput extends RegistrationStudent {
  @ApiProperty({enum:['enroll','withdraw']}) @IsIn(['enroll','withdraw']) action!:'enroll'|'withdraw';
  @ApiProperty() @Equals(true) confirmed!:boolean;
}

export class RosterStudent {
  @ApiPropertyOptional() enrollmentId?:string;
  @ApiPropertyOptional() revision?:number;
  @ApiProperty() displayName!:string;
  @ApiProperty() studentCode!:string;
  @ApiProperty({minimum:1}) listNumber!:number;
  @ApiProperty({enum:['enrolled','alternative','unassigned']})
  status!:'enrolled'|'alternative'|'unassigned';
  @ApiPropertyOptional() subjectName?:string;
  @ApiPropertyOptional() color?:string;
}

export class RosterView {
  @ApiProperty() institutionId!:string;
  @ApiProperty() academicYear!:number;
  @ApiProperty() classId!:string;
  @ApiProperty() courseId!:string;
  @ApiProperty() enrolledOnly!:boolean;
  @ApiProperty({type:[RosterStudent]}) students!:RosterStudent[];
}

export class ClassroomPath extends CoursesPath {
  @ApiProperty() @IsMongoId() classId!:string;
}

export class LinkInput {
  @ApiProperty() @IsInt() @Min(0) revision!:number;
  @ApiProperty({description:'Identificador de Classroom o cadena vacía para desvincular'})
  @IsString() @MaxLength(256) courseId!:string;
}

class StudentPair {
  @ApiProperty() @IsString() @Matches(/^[a-zA-Z0-9_-]{1,128}$/) userId!:string;
  @ApiProperty() @IsString() @Matches(/^EST-\d{1,20}$/) studentCode!:string;
}
export class MatchInput {
  @ApiProperty() @IsInt() @Min(0) revision!:number;
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty({type:[StudentPair]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500)
  @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>StudentPair) pairs!:StudentPair[];
}

export class WorkSelection {
  @ApiProperty() @IsString() @Matches(/^[a-zA-Z0-9_-]{1,128}$/) id!:string;
  @ApiProperty() @IsIn(['practice','exam']) category!:'practice'|'exam';
  @ApiProperty() @IsInt() @Min(1) number!:number;
  @ApiProperty() @IsIn([true,false]) reviewedRecipients!:boolean;
}
export class WorkInput {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) version!:string;
  @ApiProperty() @IsIn([1,2,3]) ordinal!:number;
  @ApiProperty({type:[WorkSelection]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500)
  @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>WorkSelection) items!:WorkSelection[];
}

export class SubmissionQuery {
  @ApiProperty() @IsString() @Matches(/^[a-zA-Z0-9_-]{1,128}$/) workId!:string;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) version!:string;
  @ApiProperty() @IsIn([1,2,3]) ordinal!:number;
}

class ImportSelection extends WorkSelection {
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) snapshot!:string;
}

export class ImportInput {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty() @Matches(/^[a-f0-9-]{36}$/) requestId!:string;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) version!:string;
  @ApiProperty() @IsIn([1,2,3]) ordinal!:number;
  @ApiProperty({type:[ImportSelection]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500)
  @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>ImportSelection) items!:ImportSelection[];
}

export class GradebookPath extends ClassroomPath {
  @ApiProperty() @IsIn(['1','2','3']) ordinal!:string;
}

export class ActivityInput {
  @ApiProperty() @IsMongoId() assessmentId!:string;
  @ApiProperty() @IsInt() @Min(1) revision!:number;
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty() @IsIn(['edit','remove','restore']) operation!:'edit'|'remove'|'restore';
  @ApiProperty() @IsIn(['practice','exam']) category!:'practice'|'exam';
  @ApiProperty() @IsInt() @Min(1) number!:number;
}

export class ExclusionInput {
  @ApiProperty() @IsMongoId() assessmentId!:string;
  @ApiProperty() @IsInt() @Min(1) revision!:number;
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty({type:[String]}) @IsArray() @ArrayUnique() @ArrayMaxSize(500)
  @IsMongoId({each:true}) exclude!:string[];
  @ApiProperty({type:[String]}) @IsArray() @ArrayUnique() @ArrayMaxSize(500)
  @IsMongoId({each:true}) restore!:string[];
}

export class DraftChange {
  @ApiProperty() @IsMongoId() assessmentId!:string;
  @ApiProperty() @IsMongoId() seatId!:string;
  @ApiProperty() @IsString() @Matches(/^(?:[0-9]{1,6}(?:[.,][0-9]{1,10})?|missing|copy|pending|restore)$/) value!:string;
}
export class DraftInput {
  @ApiProperty() @IsBoolean() copyConfirmed!:boolean;
  @ApiProperty() @IsInt() @Min(1) revision!:number;
  @ApiProperty() @IsString() @MaxLength(250) @Matches(/\S/) reason!:string;
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty({type:[DraftChange]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500)
  @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>DraftChange) changes!:DraftChange[];
}

class SheetChoice {
  @ApiProperty() @IsMongoId() courseId!:string;
  @ApiProperty() @IsInt() @Min(0) tabId!:number;
}
export class SheetRequest {
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsBoolean() all?:boolean;
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @Matches(/^[a-f0-9]{64}$/) stamp?:string;
  @ApiProperty() @IsString() @MaxLength(2048) url!:string;
  @ApiProperty() @IsInt() @Min(0) revision!:number;
  @ApiProperty() @IsInt() @Min(1) classRevision!:number;
  @ApiProperty() @IsBoolean() confirmed!:boolean;
  @ApiProperty({type:[SheetChoice]}) @IsArray() @ArrayMaxSize(100)
  @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>SheetChoice) choices!:SheetChoice[];
}

export class CodeRequest {
  @ApiProperty() @IsBoolean() confirmed!:boolean;
  @ApiPropertyOptional() @ValidateIf((o,v)=>o.confirmed || v!==undefined) @Matches(/^[a-f0-9]{64}$/) stamp?:string;
}

export class ReviewRequest {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty() @IsIn(['approved','rejected']) decision!:'approved'|'rejected';
  @ApiProperty() @IsString() @MaxLength(250) @Matches(/\S/) reason!:string;
  @ApiProperty({type:[String]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @ArrayUnique()
  @Matches(/^[a-f0-9]{64}$/,{each:true}) keys!:string[];
}

export class VerifyRequest {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty({type:[String]}) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @ArrayUnique()
  @Matches(/^[a-f0-9]{64}$/,{each:true}) keys!:string[];
}

export class SyncRequest extends VerifyRequest {
  @ApiProperty({writeOnly:true}) @IsString() @MaxLength(512) @Matches(/\S/) password!:string;
}

export class NoticeQuery {
  @ApiProperty({enum:['grades','announcement']}) @IsIn(['grades','announcement']) kind!:'grades'|'announcement';
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsMongoId() courseId?:string;
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsMongoId() activityId?:string;
}

export class NoticeInput extends NoticeQuery {
  @ApiProperty({type:[String],description:'Cuentas seleccionadas de la consulta de destinatarios'})
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @ArrayUnique()
  @Matches(/^[a-f0-9]{24}$/,{each:true}) userIds!:string[];
  @ApiProperty({description:'La bandeja siempre está incluida. Push queda solicitado para una fase posterior.'})
  @IsBoolean() includePush!:boolean;
  @ApiPropertyOptional({description:'Solo para comunicados'}) @ValidateIf((o,v)=>o.kind==='announcement'||v!==undefined)
  @IsString() @Matches(/\S/) @MaxLength(160) title?:string;
  @ApiPropertyOptional({description:'Solo para comunicados'}) @ValidateIf((o,v)=>o.kind==='announcement'||v!==undefined)
  @IsString() @Matches(/\S/) @MaxLength(4000) message?:string;
}

export class ConfirmNotice extends NoticeInput {
  @ApiProperty() @Equals(true) confirmed!:true;
  @ApiProperty({description:'Identificador devuelto en la vista previa'}) @Matches(/^[a-f0-9]{32}$/) requestId!:string;
  @ApiProperty({description:'Sello de la revisión que se confirma'}) @Matches(/^[a-f0-9]{64}$/) stamp!:string;
}

export class NoticeHistoryQuery {
  @ApiProperty({enum:['grades','announcement']}) @IsIn(['grades','announcement']) kind!:'grades'|'announcement';
  @ApiProperty() @Matches(/^[a-f0-9]{24}$/) courseId!:string;
}
export class NoticeRetry extends NoticeHistoryQuery {
  @ApiProperty() @Matches(/^[a-f0-9]{24}$/) batchId!:string;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) stamp!:string;
  @ApiProperty() @Equals(true) confirmed!:true;
}
