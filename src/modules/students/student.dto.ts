import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Equals, IsBoolean, IsInt, IsMongoId, IsString, Length, Matches, Min, ValidateIf } from 'class-validator';
import { InstitutionId } from '../institutions/institution.dto';

export class StudentPath extends InstitutionId {
  @ApiProperty() @IsMongoId() studentId!: string;
}

export class IdentityCheck {
  @ApiProperty() @IsString() @Length(1,100) @Matches(/\S/) identityNumber!: string;
}

export class IdentityResult {
  @ApiProperty() taken!: boolean;
  @ApiPropertyOptional() studentId?: string;
}

class StudentFields {
  @ApiProperty() @IsString() identityNumber!: string;
  @ApiProperty() @IsString() displayName!: string;
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsBoolean() hasSingleSurname?: boolean;
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsString() email?: string;
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsString() mobilePhone?: string;
}

export class CreateStudent extends StudentFields {
  @ApiPropertyOptional({default:true}) @ValidateIf((_,v)=>v!==undefined) @IsBoolean() active?: boolean;
}

export class EditStudent extends PartialType(StudentFields,{skipNullProperties:false}) {
  @ApiProperty() @IsInt() @Min(1) revision!: number;
}

export class StudentStatus {
  @ApiProperty() @IsInt() @Min(1) revision!: number;
  @ApiProperty() @IsBoolean() active!: boolean;
}

export class UnlinkClassroom {
  @ApiProperty() @IsInt() @Min(1) revision!: number;
  @ApiProperty() @IsString() @Length(1,128) classroomUserId!: string;
  @ApiProperty() @Equals(true) confirmed!: true;
}

export class StudentSummary {
  @ApiProperty() classroomLinked!: boolean;
  @ApiProperty() id!: string;
  @ApiProperty() studentCode!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() hasSingleSurname!: boolean;
  @ApiProperty() active!: boolean;
  @ApiProperty() revision!: number;
}

export class StudentView extends StudentSummary {
  @ApiPropertyOptional() classroomUserId?: string;
  @ApiProperty() identityNumber!: string;
  @ApiPropertyOptional() email?: string;
  @ApiPropertyOptional() mobilePhone?: string;
}
