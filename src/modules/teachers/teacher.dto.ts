import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsMongoId, IsString, Length, Min } from 'class-validator';
import { InstitutionId } from '../institutions/institution.dto';

export class TeacherPath extends InstitutionId {
  @ApiProperty() @IsMongoId() teacherId!: string;
}

export class TeacherName {
  @ApiProperty({ example: 'Andrea Flores', maxLength: 160 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value)
  @IsString() @Length(1, 160) displayName!: string;
}

export class EditTeacher extends TeacherName {
  @ApiProperty({ example: 1, description: 'Revisión actual de la ficha.' })
  @IsInt() @Min(1) revision!: number;
}

export class TeacherStatus {
  @ApiProperty({ example: false }) @IsBoolean() active!: boolean;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) revision!: number;
}

export class TeacherView extends EditTeacher {
  @ApiProperty() id!: string;
  @ApiProperty() institutionId!: string;
  @ApiProperty() active!: boolean;
}
