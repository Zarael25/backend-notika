import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsMongoId, IsString, Length, Matches, Max, Min } from 'class-validator';
import { InstitutionId } from '../institutions/institution.dto';
import { levels, shifts } from './schemas/course.schema';

export class CoursesPath extends InstitutionId {
  @ApiProperty({example:'2026'}) @Matches(/^[1-9]\d{3}$/) year!:string;
}
export class CoursePath extends CoursesPath {
  @ApiProperty() @IsMongoId() courseId!:string;
}
export class CourseInput {
  @ApiProperty({enum:[...levels],example:'secondary'})
  @IsIn(levels) level!:typeof levels[number];

  @ApiProperty({minimum:1,maximum:6,example:3,description:'Inicial admite únicamente 1 y 2.'})
  @IsInt() @Min(1) @Max(6) grade!:number;

  @ApiProperty({example:'A',maxLength:4})
  @Transform(({value})=>typeof value==='string'?value.trim().toUpperCase():value)
  @IsString() @Length(1,4) section!:string;

  @ApiProperty({enum:[...shifts],example:'morning'})
  @IsIn(shifts) shift!:typeof shifts[number];
}
export class CourseStatus {
  @ApiProperty({example:false}) @IsBoolean() active!:boolean;
}
export class CourseView extends CourseInput {
  @ApiProperty() id!:string;
  @ApiProperty() institutionId!:string;
  @ApiProperty() academicYear!:number;
  @ApiProperty() active!:boolean;
  @ApiProperty({description:'Matrículas activas del curso en la gestión.'}) enrollmentCount!:number;
}
