import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { InstitutionId } from '../institutions/institution.dto';
import { UnlinkClassroom, CreateStudent, EditStudent, IdentityCheck, IdentityResult, StudentPath, StudentStatus, StudentSummary, StudentView } from './student.dto';
import { Password } from '../auth/password.dto';
import { IsInt, Min } from 'class-validator';
import { StudentsService } from './students.service';

class ReplacePassword extends Password {
  @ApiProperty() @IsInt() @Min(1) revision!: number;
}

const client = { name:'X-Notika-Client', required:true, schema:{type:'string',default:'web'} };

@ApiTags('Estudiantes')
@ApiCookieAuth('web')
@ApiResponse({status:400,description:'Datos inválidos.'})
@ApiResponse({status:401,description:'Sesión inválida.'})
@ApiResponse({status:403,description:'Solo propietario web.'})
@ApiResponse({status:404,description:'Institución o estudiante no disponible.'})
@ApiResponse({status:409,description:'Carnet registrado o revisión desactualizada.'})
@Controller('institutions/:id/students')
export class StudentsController {
  constructor(private readonly students: StudentsService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:[StudentSummary]})
  list(@Credential() header:string,@Param() path:InstitutionId) {
    return this.students.list(header,path.id);
  }

  @Get(':studentId') @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:StudentView})
  detail(@Credential() header:string,@Param() path:StudentPath) {
    return this.students.detail(header,path);
  }

  @Post('check') @HttpCode(200) @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:IdentityResult})
  check(@Credential() header:string,@Param() path:InstitutionId,@Body() input:IdentityCheck) {
    return this.students.check(header,path.id,input.identityNumber);
  }

  @Post() @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:201,type:StudentView})
  create(@Credential() header:string,@Param() path:InstitutionId,@Body() input:CreateStudent) {
    return this.students.create(header,path.id,input);
  }

  @Patch(':studentId/classroom') @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:StudentSummary})
  unlinkClassroom(@Credential() header:string,@Param() path:StudentPath,@Body() input:UnlinkClassroom) {
    return this.students.unlinkClassroom(header,path,input);
  }

  @Patch(':studentId/status') @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:StudentSummary})
  status(@Credential() header:string,@Param() path:StudentPath,@Body() input:StudentStatus) {
    return this.students.status(header,path,input);
  }

  @Put(':studentId/password') @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:StudentSummary})
  password(@Credential() header:string,@Param() path:StudentPath,@Body() input:ReplacePassword) {
    return this.students.password(header,path,input.revision,input.password);
  }

  @Patch(':studentId') @ApiHeader(client) @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:StudentView})
  edit(@Credential() header:string,@Param() path:StudentPath,@Body() input:EditStudent) {
    return this.students.edit(header,path,input);
  }
}
