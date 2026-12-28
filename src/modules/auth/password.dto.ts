import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

export class Password {
  @ApiProperty({ format: 'password', writeOnly: true, minLength: 15, maxLength: 128 })
  @IsString() @Length(15, 128) @Matches(/\S/)
  password!: string;
}
