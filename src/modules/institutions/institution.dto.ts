import { Transform, type TransformFnParams } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsMongoId, IsString, MaxLength, Min, MinLength, ValidateBy, ValidateIf } from 'class-validator';
import { departments } from './schemas/institution.schema';

const trim = ({value}:TransformFnParams) => typeof value === 'string' ? value.trim() : value;
const optional = (arg:TransformFnParams) => trim(arg) === '' ? undefined : trim(arg);
const present = (_:unknown, value:unknown) => value !== undefined;

function thumbnail(value:unknown) {
  if (typeof value !== 'string' || value.length > 90000 || !value.startsWith('data:image/png;base64,')) return false;
  const encoded = value.slice(22);
  const png = Buffer.from(encoded,'base64');
  if (png.length < 57 || png.toString('base64') !== encoded ||
      png.subarray(0,16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      png.subarray(-12).toString('hex') !== '0000000049454e44ae426082') return false;
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  return width > 0 && width <= 160 && height > 0 && height <= 160;
}

export class InstitutionId {
  @ApiProperty() @IsMongoId() id!: string;
}
export class CreateInstitution {
  @ApiProperty({example:'Unidad Educativa Ejemplo',maxLength:120})
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name!:string;

  @ApiPropertyOptional({maxLength:32,description:'Código SIE único, conservando ceros iniciales.'})
  @Transform(arg => typeof arg.value === 'string' ? arg.value.trim().toUpperCase() || undefined : arg.value)
  @ValidateIf(present) @IsString() @MaxLength(32) sie?:string;

  @ApiPropertyOptional({default:true}) @ValidateIf(present) @IsBoolean() active?:boolean;

  @ApiPropertyOptional({enum:departments})
  @Transform(optional) @ValidateIf(present) @IsIn(departments) department?:string;

  @ApiPropertyOptional({maxLength:90})
  @Transform(optional) @ValidateIf(present) @IsString() @MaxLength(90) town?:string;

  @ApiPropertyOptional({maxLength:180})
  @Transform(optional) @ValidateIf(present) @IsString() @MaxLength(180) address?:string;

  @ApiPropertyOptional({maxLength:90000,description:'Miniatura PNG de hasta 160 × 160 como data:image/png;base64,…'})
  @ValidateIf(present) @ValidateBy({name:'thumbnail',validator:{validate:thumbnail}}) logo?:string;
}

export class EditInstitution extends CreateInstitution {
  @ApiProperty({description:'Revisión que devolvió la consulta de la institución.'})
  @IsInt() @Min(0) revision!:number;

  @ApiProperty() @IsBoolean() declare active:boolean;
}
