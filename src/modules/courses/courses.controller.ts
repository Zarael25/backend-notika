import { Body, Controller, Get, Header, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { CourseInput, CoursePath, CoursesPath, CourseStatus, CourseView } from './course.dto';
import { CoursesService } from './courses.service';

const client={name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}};

@ApiTags('Cursos y paralelos')
@ApiCookieAuth('web')
@ApiResponse({status:400,description:'Datos de curso o ruta inválidos.'})
@ApiResponse({status:401,description:'Sesión inválida o vencida.'})
@ApiResponse({status:403,description:'Canal, permisos o encabezado de cliente inválidos.'})
@ApiResponse({status:404,description:'Institución, gestión o curso no disponible.'})
@ApiResponse({status:409,description:'Curso duplicado, historial vinculado o calendario inconsistente.'})
@Controller('institutions/:id/years/:year/courses')
export class CoursesController {
  constructor(private readonly service:CoursesService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Listar cursos de la gestión. Luzmin solo ve cursos activos de sus clases autorizadas.'})
  @ApiResponse({status:200,type:[CourseView]})
  list(@Credential() header:string,@Param() path:CoursesPath) {
    return this.service.read(header,path);
  }

  @Get(':courseId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar un curso por su identificador'})
  @ApiResponse({status:200,type:CourseView})
  async detail(@Credential() header:string,@Param() path:CoursePath) {
    return (await this.service.read(header,path))[0];
  }

  @Post() @ApiHeader(client)
  @ApiOperation({summary:'Registrar un curso activo como propietario'})
  @ApiResponse({status:201,type:CourseView})
  create(@Credential() header:string,@Param() path:CoursesPath,@Body() body:CourseInput) {
    return this.service.save(header,path,body);
  }

  @Put(':courseId') @ApiHeader(client)
  @ApiOperation({summary:'Editar un curso sin vínculos históricos como propietario'})
  @ApiResponse({status:200,type:CourseView})
  edit(@Credential() header:string,@Param() path:CoursePath,@Body() body:CourseInput) {
    return this.service.save(header,path,body);
  }

  @Patch(':courseId/status') @ApiHeader(client)
  @ApiOperation({summary:'Desactivar o reactivar un curso como propietario conservando el historial'})
  @ApiResponse({status:200,type:CourseView})
  status(@Credential() header:string,@Param() path:CoursePath,@Body() body:CourseStatus) {
    return this.service.save(header,path,body);
  }
}
