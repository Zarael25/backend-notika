import { Credential } from '../auth/transport';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsIn, IsMongoId, ValidateIf } from 'class-validator';
import { AccessService, actions, delegated } from './access.service';

class Check {
  @ApiProperty() @IsMongoId() classId!: string;
  @ApiProperty({enum:[...actions]}) @IsIn(actions) action!: typeof actions[number];
  @ApiPropertyOptional() @ValidateIf((_,v)=>v!==undefined) @IsMongoId() classEnrollmentId?: string;
}
class GrantTarget {
  @ApiProperty() @IsMongoId() classId!: string;
  @ApiProperty() @IsMongoId() membershipId!: string;
}
class Grant {
  @ApiProperty({enum:[...delegated],isArray:true})
  @IsArray() @ArrayUnique() @IsIn(delegated,{each:true}) permissions!: string[];
}

@ApiTags('Permisos y auditoría')
@ApiCookieAuth('web')
@Controller('access')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Post('check') @ApiBearerAuth() @HttpCode(200)
  @ApiOperation({summary:'Comprobar el permiso sin ejecutar la acción'})
  async check(@Credential() token: string, @Body() input: Check) {
    await this.access.authorize(token,input.classId,input.action,input.classEnrollmentId);
    return {allowed:true};
  }

  @Put('classes/:classId/grants/:membershipId') @HttpCode(204)
  @ApiOperation({summary:'Sustituir permisos de asistente. Una lista vacía revoca el acceso.'})
  grant(@Credential() token:string,@Param() target:GrantTarget,@Body() body:Grant) {
    return this.access.setGrant(token,target.classId,target.membershipId,body.permissions);
  }

  @Get('audit') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar las 50 acciones web más recientes como propietario',
    description:'Incluye cambios de cursos, profesores, materias, grupos y clases con estado anterior y confirmado cuando corresponda. Las consultas de listas registran clase y curso sin datos de estudiantes. Los rechazos no incluyen fichas.'})
  recent(@Credential() token:string) {
    return this.access.recent(token);
  }
}
