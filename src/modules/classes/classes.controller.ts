import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { CoursePath, CoursesPath } from '../courses/course.dto';
import { ClassInput, ClassView, GroupRegistration, RegistrationInput, RosterPath, RosterView, SubjectClassesPath, TeacherClassesPath } from './class.dto';
import { ClassesService } from './classes.service';

@ApiTags('Clases')
@ApiCookieAuth('web')
@ApiResponse({status:400,description:'Revisa cursos, identificadores y máximos.'})
@ApiResponse({status:401,description:'Sesión vencida.'})
@ApiResponse({status:403,description:'Sesión web sin autorización para esta operación.'})
@ApiResponse({status:404,description:'Institución, gestión, curso, profesor o materia no disponible.'})
@ApiResponse({status:409,description:'Curso no disponible, ya asignado o configuración incompatible.'})
@Controller('institutions/:id/years/:year/classes')
export class ClassesController {
  constructor(private readonly service: ClassesService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar asignaciones de la gestión'})
  @ApiResponse({status:200,type:[ClassView]})
  list(@Credential() header:string,@Param() path:CoursesPath) {
    return this.service.list(header,path.id,Number(path.year));
  }

  @Get('by-subject/:subjectId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar clases y profesores de una materia según los permisos de la sesión'})
  @ApiResponse({status:200,type:[ClassView]})
  forSubject(@Credential() header:string,@Param() path:SubjectClassesPath) {
    return this.service.list(header,path.id,Number(path.year),{subjectId:path.subjectId});
  }

  @Get('by-teacher/:teacherId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar clases de un profesor en la gestión (administrador web)'})
  @ApiResponse({status:200,type:[ClassView]})
  forTeacher(@Credential() header:string,@Param() path:TeacherClassesPath) {
    return this.service.list(header,path.id,Number(path.year),{teacherId:path.teacherId});
  }

  @Get('by-course/:courseId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar materias, profesores y clases de un curso según la sesión'})
  @ApiResponse({status:200,type:[ClassView]})
  forCourse(@Credential() header:string,@Param() path:CoursePath) {
    return this.service.list(header,path.id,Number(path.year),{courseId:path.courseId});
  }

  @Get(':classId/courses/:courseId/roster') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar la lista de un paralelo de la clase según los permisos de la sesión'})
  @ApiResponse({status:200,type:RosterView})
  roster(@Credential() header:string,@Param() path:RosterPath) {
    return this.service.roster(header,path);
  }

  @Post(':classId/courses/:courseId/group-registration') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:200,type:RosterView})
  enrollGroup(@Credential() header:string,@Param() path:RosterPath,@Body() input:GroupRegistration) {
    return this.service.registration(header,path,input);
  }

  @Post(':classId/courses/:courseId/registrations') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiResponse({status:200,type:RosterView})
  registration(@Credential() header:string,@Param() path:RosterPath,@Body() input:RegistrationInput) {
    return this.service.registration(header,path,input);
  }

  @Post() @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiOperation({summary:'Crear una clase de uno o varios cursos sin matricular alumnos'})
  @ApiResponse({status:201,type:ClassView})
  create(@Credential() header:string,@Param() path:CoursesPath,@Body() input:ClassInput) {
    return this.service.create(header,path.id,Number(path.year),input);
  }
}
