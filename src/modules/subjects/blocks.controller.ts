import { Body, Controller, Get, Header, Param, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Credential } from '../auth/transport';
import { InstitutionId } from '../institutions/institution.dto';
import { BlockCatalog, BlockDirectory } from './blocks.dto';
import { SubjectsService } from './subjects.service';

@ApiTags('Grupos excluyentes')
@ApiCookieAuth('web')
@Controller('institutions/:id/exclusive-blocks')
@ApiResponse({status:403,description:'Solo el administrador web puede gestionar grupos.'})
@ApiResponse({status:404,description:'Institución no disponible.'})
@ApiResponse({status:409,description:'Revisión desactualizada, grupo en uso o materia no disponible.'})
export class BlocksController {
  constructor(private readonly service: SubjectsService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar grupos, materias asociadas y referencias de clases'})
  @ApiResponse({status:200,type:BlockDirectory})
  list(@Credential() header:string,@Param() path:InstitutionId) {
    return this.service.blocks(header,path.id);
  }

  @Put() @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiOperation({summary:'Reemplazar el catálogo completo sin modificar clases ni matrículas anteriores'})
  @ApiResponse({status:200,type:BlockDirectory})
  @ApiResponse({status:400,description:'Revisa los códigos, nombres y materias repetidas.'})
  save(@Credential() header:string,@Param() path:InstitutionId,@Body() input:BlockCatalog) {
    return this.service.blocks(header,path.id,input);
  }
}
