import { CoursePath, CoursesPath } from '../courses/course.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsIn, ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsMongoId, IsObject, Min, ValidateNested } from 'class-validator';

export class TeacherClassesPath extends CoursesPath {
  @ApiProperty() @IsMongoId() teacherId!:string;
}

export class SubjectClassesPath extends CoursesPath {
  @ApiProperty() @IsMongoId() subjectId!:string;
}

class Limits {
  @ApiProperty({example:40}) @IsInt() @Min(1) practice!:number;
  @ApiProperty({example:45}) @IsInt() @Min(1) exam!:number;
}

export class ClassInput {
  @ApiProperty() @IsMongoId() subjectId!:string;
  @ApiProperty() @IsMongoId() teacherId!:string;
  @ApiProperty({type:[String]}) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsMongoId({each:true})
  courseIds!:string[];
  @ApiProperty({type:[Limits],description:'Máximos del primer, segundo y tercer trimestre, en ese orden.'})
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(3) @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>Limits) terms!:Limits[];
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
  @ApiProperty({type:[Limits]}) terms!:Limits[];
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
