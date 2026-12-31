import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { CoursesPath } from '../courses/course.dto';
import { AnnualDirectory, CreateEnrollment, GroupTransfer, TransferEnrollment } from './enrollment.dto';
import { ConfirmInput, ConfirmResult, PreviewInput, PreviewResult } from './preview';
import { EnrollmentsService } from './enrollments.service';

@ApiTags('Matrículas')
@ApiCookieAuth('web')
@ApiResponse({status:400,description:'Datos inválidos.'})
@ApiResponse({status:401,description:'Sesión inválida.'})
@ApiResponse({status:403,description:'Solo propietario web.'})
@ApiResponse({status:404,description:'Institución, gestión, curso o estudiante no disponible.'})
@ApiResponse({status:409,description:'La matrícula ya existe o hay un conflicto en la gestión.'})
@Controller('institutions/:id/years/:year/enrollments')
export class EnrollmentsController {
  constructor(private readonly service:EnrollmentsService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiResponse({status:200,type:AnnualDirectory})
  list(@Credential() header:string,@Param() path:CoursesPath) {
    return this.service.directory(header,path);
  }

  @Post('preview') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:200,type:PreviewResult})
  preview(@Credential() header:string,@Param() path:CoursesPath,@Body() input:PreviewInput) {
    return this.service.preview(header,path,input);
  }

  @Post('confirm') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:200,type:ConfirmResult})
  confirm(@Credential() header:string,@Param() path:CoursesPath,@Body() input:ConfirmInput) {
    return this.service.confirm(header,path,input);
  }

  @Post('group-transfer') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:200,type:AnnualDirectory})
  groupTransfer(@Credential() header:string,@Param() path:CoursesPath,@Body() input:GroupTransfer) {
    return this.service.directory(header,path,input);
  }

  @Post('transfer') @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:201,type:AnnualDirectory})
  transfer(@Credential() header:string,@Param() path:CoursesPath,@Body() input:TransferEnrollment) {
    return this.service.directory(header,path,input);
  }

  @Post() @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:201,type:AnnualDirectory})
  create(@Credential() header:string,@Param() path:CoursesPath,@Body() input:CreateEnrollment) {
    return this.service.directory(header,path,input);
  }
}
