import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { CoursePath, CoursesPath } from '../courses/course.dto';
import { NoticeHistoryQuery, NoticeRetry, NoticeInput, ConfirmNotice, NoticeQuery, VerifyRequest, SyncRequest, ReviewRequest, CodeRequest, SheetRequest, DraftInput, ExclusionInput, ActivityInput, GradebookPath, ImportInput, SubmissionQuery, WorkInput, AnnualLimitsInput, MatchInput, ClassroomPath, LinkInput, ClassInput, ClassView, GroupRegistration, RegistrationInput, RosterPath, RosterView, SubjectClassesPath, TeacherClassesPath } from './class.dto';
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

  @Get(':classId/gradebook/:ordinal/notice-history') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar envíos del administrador por trimestre, clase, paralelo y tipo'})
  history(@Credential() header:string,@Param() path:GradebookPath,@Query() query:NoticeHistoryQuery){
    return this.service.noticeHistory(header,path,query);
  }

  @Post(':classId/gradebook/:ordinal/notice-retry') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Reintentar solo los canales pendientes revisados del lote original'})
  @ApiResponse({status:409,description:'El estado cambió. Actualiza el historial.'})
  retryNotice(@Credential() header:string,@Param() path:GradebookPath,@Body() input:NoticeRetry){
    return this.service.retryNotice(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/notice-preview') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Revisar destinatarios, exclusiones, contenido y canales sin enviar'})
  @ApiResponse({status:200,description:'Devuelve recipients, exclusions, title, message, channels y, si hay destinatarios, requestId y stamp.'})
  previewNotice(@Credential() header:string,@Param() path:GradebookPath,@Body() input:NoticeInput){
    return this.service.previewNotice(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/notice-confirm') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Confirmar la revisión y guardar un mensaje por destinatario en bandeja'})
  @ApiResponse({status:200,description:'Devuelve batchId, requestId, recipientCount, deliveredAt, pushRequested y replayed. No contacta con Expo.'})
  @ApiResponse({status:409,description:'Revisión desactualizada o identificador reutilizado con datos distintos.'})
  confirmNotice(@Credential() header:string,@Param() path:GradebookPath,@Body() input:ConfirmNotice){
    return this.service.confirmNotice(header,path,input);
  }

  @Get(':classId/gradebook/:ordinal/notice-recipients') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar destinatarios activos y versiones pendientes de aviso sin enviar mensajes'})
  recipients(@Credential() header:string,@Param() path:GradebookPath,@Query() query:NoticeQuery){
    return this.service.recipients(header,path,query);
  }

  @Post(':classId/gradebook/:ordinal/verify') @HttpCode(200) @Header('Cache-Control','no-store')
  verify(@Credential() header:string,@Param() path:GradebookPath,@Body() input:VerifyRequest){
    return this.service.verifyGrades(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/sync') @HttpCode(200) @Header('Cache-Control','no-store')
  sync(@Credential() header:string,@Param() path:GradebookPath,@Body() input:SyncRequest){
    return this.service.syncGrades(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/decisions') @HttpCode(200) @Header('Cache-Control','no-store')
  decide(@Credential() header:string,@Param() path:GradebookPath,@Body() input:ReviewRequest){
    return this.service.previewSync(header,path,input);
  }

  @Get(':classId/gradebook/:ordinal/daily') @Header('Cache-Control','no-store')
  daily(@Credential() header:string,@Param() path:GradebookPath){
    return this.service.previewSync(header,path,undefined,true);
  }

  @Get(':classId/gradebook/:ordinal/sync-preview') @Header('Cache-Control','no-store')
  syncPreview(@Credential() header:string,@Param() path:GradebookPath){
    return this.service.previewSync(header,path);
  }

  @Post(':classId/gradebook/:ordinal/headers') @HttpCode(200) @Header('Cache-Control','no-store')
  headers(@Credential() header:string,@Param() path:GradebookPath,@Body() input:CodeRequest){
    return this.service.headers(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/codes') @HttpCode(200) @Header('Cache-Control','no-store')
  codes(@Credential() header:string,@Param() path:GradebookPath,@Body() input:CodeRequest){
    return this.service.codes(header,path,input);
  }

  @Get(':classId/gradebook/:ordinal/sheet') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar el archivo trimestral y sus pestañas por paralelo'})
  sheet(@Credential() header:string,@Param() path:GradebookPath){
    return this.service.sheet(header,path);
  }

  @Post(':classId/gradebook/:ordinal/sheet') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Validar el archivo y confirmar los destinos de la clase'})
  linkSheet(@Credential() header:string,@Param() path:GradebookPath,@Body() input:SheetRequest){
    return this.service.sheet(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/drafts') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Guardar correcciones como borradores'})
  drafts(@Credential() header:string,@Param() path:GradebookPath,@Body() input:DraftInput) {
    return this.service.drafts(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/exclusions') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Actualizar las exclusiones locales por actividad e inscripción'})
  exclusions(@Credential() header:string,@Param() path:GradebookPath,@Body() input:ExclusionInput) {
    return this.service.exclusions(header,path,input);
  }

  @Post(':classId/gradebook/:ordinal/activity') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Administrar una actividad importada en Notika'})
  activity(@Credential() header:string,@Param() path:GradebookPath,@Body() input:ActivityInput) {
    return this.service.activity(header,path,input);
  }

  @Get(':classId/gradebook/:ordinal/audit') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar los eventos de evaluación de la clase y el trimestre'})
  gradeAudit(@Credential() header:string,@Param() path:GradebookPath) {
    return this.service.gradeAudit(header,path);
  }

  @Get(':classId/gradebook/:ordinal/comparison') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Comparar originales, ajustes y publicaciones sin modificar el registro'})
  comparison(@Credential() header:string,@Param() path:GradebookPath) {
    return this.service.gradebook(header,path,true);
  }

  @Get(':classId/gradebook/:ordinal') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar el registro guardado de la clase y el trimestre'})
  gradebook(@Credential() header:string,@Param() path:GradebookPath) {
    return this.service.gradebook(header,path);
  }

  @Get('annual-limits') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar máximos de todas las materias de la gestión'})
  limits(@Credential() header:string,@Param() path:CoursesPath) {
    return this.service.limits(header,path.id,Number(path.year));
  }

  @Post('annual-limits') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Aplicar los máximos a todas las materias y trimestres de la gestión'})
  applyLimits(@Credential() header:string,@Param() path:CoursesPath,@Body() input:AnnualLimitsInput) {
    return this.service.limits(header,path.id,Number(path.year),input);
  }

  @Post(':classId/classroom/imports') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Confirmar el lote revisado sin publicar notas'})
  importGrades(@Credential() header:string,@Param() path:ClassroomPath,@Body() input:ImportInput) {
    return this.service.importGrades(header,path,input);
  }

  @Get(':classId/classroom/imports') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar los últimos lotes de la clase'})
  importHistory(@Credential() header:string,@Param() path:ClassroomPath) {
    return this.service.importHistory(header,path);
  }

  @Post(':classId/classroom/submissions') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar entregas y notas originales sin guardar calificaciones'})
  submissions(@Credential() header:string,@Param() path:ClassroomPath,@Body() input:SubmissionQuery) {
    return this.service.submissions(header,path,input);
  }

  @Get(':classId/classroom/work') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar los trabajos publicados por tema y trimestre'})
  work(@Credential() header:string,@Param() path:ClassroomPath) {
    return this.service.work(header,path);
  }

  @Post(':classId/classroom/work') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Registrar actividades seleccionadas sin importar notas'})
  classify(@Credential() header:string,@Param() path:ClassroomPath,@Body() input:WorkInput) {
    return this.service.work(header,path,input);
  }

  @Get(':classId/classroom/students') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Comparar estudiantes de Classroom y paralelos de la clase'})
  compare(@Credential() header:string,@Param() path:ClassroomPath) {
    return this.service.matches(header,path);
  }

  @Post(':classId/classroom/students') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Confirmar correspondencias de estudiantes seleccionadas'})
  match(@Credential() header:string,@Param() path:ClassroomPath,@Body() input:MatchInput) {
    return this.service.matches(header,path,input);
  }

  @Get(':classId/classroom') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar cursos de Google de la cuenta docente y el vínculo actual'})
  classroom(@Credential() header:string,@Param() path:ClassroomPath) {
    return this.service.classroom(header,path);
  }

  @Post(':classId/classroom') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Vincular o desvincular un curso de Classroom para toda la clase'})
  link(@Credential() header:string,@Param() path:ClassroomPath,@Body() input:LinkInput) {
    return this.service.classroom(header,path,input);
  }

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
