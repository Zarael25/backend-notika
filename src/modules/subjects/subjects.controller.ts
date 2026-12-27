import { Body, Controller, Get, Header, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { InstitutionId } from '../institutions/institution.dto';
import { EditSubject, SubjectInput, SubjectPath, SubjectStatus, SubjectView } from './subject.dto';
import { SubjectsService } from './subjects.service';

const client = { name: 'X-Notika-Client', required: true, schema: { type: 'string', default: 'web' } };

@ApiTags('Materias')
@ApiCookieAuth('web')
@ApiResponse({status:400, description:'Nombre, color, revisión o identificador inválido.'})
@ApiResponse({status:401, description:'Sesión inválida o vencida.'})
@ApiResponse({status:403, description:'Solo el propietario puede modificar el catálogo.'})
@ApiResponse({status:404, description:'Institución o materia no disponible.'})
@ApiResponse({status:409, description:'Nombre duplicado, revisión desactualizada o matrículas activas.'})
@Controller('institutions/:id/subjects')
export class SubjectsController {
  constructor(private readonly service: SubjectsService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Listar materias activas e inactivas de la institución'})
  @ApiResponse({status:200,type:[SubjectView]})
  list(@Credential() header:string, @Param() path:InstitutionId) {
    return this.service.read(header,path.id);
  }

  @Get(':subjectId') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar la ficha de una materia'})
  @ApiResponse({status:200,type:SubjectView})
  async detail(@Credential() header:string, @Param() path:SubjectPath) {
    return (await this.service.read(header,path.id,path.subjectId))[0];
  }

  @Post() @ApiHeader(client)
  @ApiOperation({summary:'Registrar una materia con su color'})
  @ApiResponse({status:201,type:SubjectView})
  create(@Credential() header:string, @Param() path:InstitutionId, @Body() input:SubjectInput) {
    return this.service.save(header,path.id,{input});
  }

  @Put(':subjectId') @ApiHeader(client)
  @ApiOperation({summary:'Editar el nombre y el color de la materia'})
  @ApiResponse({status:200,type:SubjectView})
  edit(@Credential() header:string, @Param() path:SubjectPath, @Body() input:EditSubject) {
    return this.service.save(header,path.id,{subjectId:path.subjectId,input});
  }

  @Patch(':subjectId/status') @ApiHeader(client)
  @ApiOperation({summary:'Desactivar o reactivar conservando las clases anteriores'})
  @ApiResponse({status:200,type:SubjectView})
  status(@Credential() header:string, @Param() path:SubjectPath, @Body() input:SubjectStatus) {
    return this.service.save(header,path.id,{subjectId:path.subjectId,input});
  }
}
