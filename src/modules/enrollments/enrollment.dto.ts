import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Equals, IsInt, IsMongoId, Min } from 'class-validator';

export class CreateEnrollment {
  @ApiProperty() @IsMongoId() studentId!:string;
  @ApiProperty() @IsMongoId() courseId!:string;
}

export class TransferEnrollment extends CreateEnrollment {
  @ApiProperty() @IsMongoId() fromEnrollmentId!:string;
  @ApiProperty() @IsInt() @Min(0) revision!:number;
  @ApiProperty({enum:[true]}) @Equals(true) confirmed!:boolean;
}

export class TransferView {
  @ApiProperty() fromCourseId!:string;
  @ApiProperty() toCourseId!:string;
  @ApiProperty() at!:string;
}

export class AnnualStudent {
  @ApiProperty() revision!:number;
  @ApiProperty({type:[TransferView]}) transfers!:TransferView[];
  @ApiProperty() studentId!:string;
  @ApiProperty() displayName!:string;
  @ApiProperty() studentCode!:string;
  @ApiProperty() active!:boolean;
  @ApiPropertyOptional() enrollmentId?:string;
  @ApiPropertyOptional() courseId?:string;
  @ApiPropertyOptional() listNumber?:number;
}

export class AnnualDirectory {
  @ApiProperty() institutionId!:string;
  @ApiProperty() academicYear!:number;
  @ApiProperty({type:[AnnualStudent]}) students!:AnnualStudent[];
}
