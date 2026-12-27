import { Body, Controller, Get, Header, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { InstitutionId } from '../institutions/institution.dto';
import { EditTeacher, TeacherName, TeacherPath, TeacherStatus, TeacherView } from './teacher.dto';
import { TeachersService } from './teachers.service';

const client = { name: 'X-Notika-Client', required: true, schema: { type: 'string', default: 'web' } };

@ApiTags('Profesores')
@ApiCookieAuth('web')
@ApiResponse({status:400, description:'Nombre, revisión o identificador inválido.'})
@ApiResponse({status:401, description:'Sesión inválida o vencida.'})
@ApiResponse({status:403, description:'Se requiere la sesión web del propietario.'})
@ApiResponse({status:404, description:'Institución o profesor no disponible.'})
@ApiResponse({status:409, description:'La ficha cambió. Consulta su revisión actual.'})
@Controller('institutions/:id/teachers')
export class TeachersController {
  constructor(private readonly service: TeachersService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Listar profesores activos e inactivos de la institución'})
  @ApiResponse({status:200,type:[TeacherView]})
  list(@Credential() header:string, @Param() path:InstitutionId) {
    return this.service.read(header,path.id);
  }

  @Get(':teacherId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar la ficha de un profesor'})
  @ApiResponse({status:200,type:TeacherView})
  async detail(@Credential() header:string, @Param() path:TeacherPath) {
    return (await this.service.read(header,path.id,path.teacherId))[0];
  }

  @Post() @ApiHeader(client)
  @ApiOperation({summary:'Registrar un profesor sin crear una cuenta de acceso'})
  @ApiResponse({status:201,type:TeacherView})
  create(@Credential() header:string, @Param() path:InstitutionId, @Body() input:TeacherName) {
    return this.service.save(header,path.id,{input});
  }

  @Put(':teacherId') @ApiHeader(client)
  @ApiOperation({summary:'Editar el nombre del profesor'})
  @ApiResponse({status:200,type:TeacherView})
  edit(@Credential() header:string, @Param() path:TeacherPath, @Body() input:EditTeacher) {
    return this.service.save(header,path.id,{teacherId:path.teacherId,input});
  }

  @Patch(':teacherId/status') @ApiHeader(client)
  @ApiOperation({summary:'Desactivar o reactivar conservando las clases anteriores'})
  @ApiResponse({status:200,type:TeacherView})
  status(@Credential() header:string, @Param() path:TeacherPath, @Body() input:TeacherStatus) {
    return this.service.save(header,path.id,{teacherId:path.teacherId,input});
  }
}
