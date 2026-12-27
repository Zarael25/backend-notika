import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsMongoId, IsString, Length, Matches, Min } from 'class-validator';
import { InstitutionId } from '../institutions/institution.dto';

export class SubjectPath extends InstitutionId {
  @ApiProperty() @IsMongoId() subjectId!: string;
}

export class SubjectInput {
  @ApiProperty({ example: 'Matemática', maxLength: 160 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value)
  @IsString() @Length(1, 160) name!: string;

  @ApiProperty({ example: '#7C3AED', pattern: '^#[0-9A-Fa-f]{6}$' })
  @IsString() @Matches(/^#[0-9A-Fa-f]{6}$/) color!: string;
}

export class EditSubject extends SubjectInput {
  @ApiProperty({ example: 1, description: 'Revisión actual de la ficha.' })
  @IsInt() @Min(1) revision!: number;
}

export class SubjectStatus {
  @ApiProperty({ example: false }) @IsBoolean() active!: boolean;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) revision!: number;
}

export class SubjectView extends EditSubject {
  @ApiPropertyOptional({ type:'object', additionalProperties:{type:'array',items:{type:'string'}},
    description:'Identificadores de cursos por gestión. Solo en consultas.' })
  groups?: Record<string,string[]>;
  @ApiProperty() id!: string;
  @ApiProperty() institutionId!: string;
  @ApiProperty() active!: boolean;
}
