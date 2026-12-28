import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsInt, IsMongoId, IsObject, IsString, Length, Matches, Min, ValidateNested } from 'class-validator';

export class Block {
  @ApiProperty({example:'TEC-3'})
  @Transform(({value})=>typeof value==='string'?value.trim().toUpperCase():value)
  @IsString() @Matches(/^[A-Z0-9][A-Z0-9_-]{0,63}$/) code!:string;

  @ApiProperty({example:'Técnica'})
  @Transform(({value})=>typeof value==='string'?value.trim().replace(/\s+/g,' '):value)
  @IsString() @Length(1,120) name!:string;

  @ApiProperty({type:[String]})
  @IsArray() @ArrayUnique() @IsMongoId({each:true}) subjectIds!:string[];
}

export class BlockCatalog {
  @ApiProperty({example:0}) @IsInt() @Min(0) revision!:number;
  @ApiProperty({type:[Block]}) @IsArray() @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>Block) blocks!:Block[];
}

export class BlockDirectory extends BlockCatalog {
  @ApiProperty() institutionId!:string;
  @ApiProperty({type:[String]}) usedCodes!:string[];
  @ApiProperty({type:[String]}) subjectsWithClasses!:string[];
}
