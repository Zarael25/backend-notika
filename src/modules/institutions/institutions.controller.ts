import { Body, Controller, Get, Header, Param, Post, Put } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CreateInstitution, EditInstitution, InstitutionId } from './institution.dto';
import { InstitutionsService } from './institutions.service';
import { Credential } from '../auth/transport';

const client = {name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}};

@ApiTags('Instituciones')
@ApiCookieAuth('web')
@ApiResponse({status:401,description:'Sesión inválida o vencida.'})
@ApiResponse({status:403,description:'Operación no autorizada.'})
@Controller('institutions')
export class InstitutionsController {
  constructor(private readonly service:InstitutionsService) {}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Listar instituciones visibles y recuentos de la gestión activa'})
  list(@Credential() header:string) { return this.service.list(header); }

  @Get(':id') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar una institución por ID'})
  @ApiResponse({status:404,description:'Institución no disponible.'})
  async detail(@Credential() header:string,@Param() target:InstitutionId) {
    return (await this.service.list(header,target.id))[0];
  }

  @Post() @ApiHeader(client)
  @ApiOperation({summary:'Registrar una institución como propietario',description:'Solo el nombre es obligatorio. La gestión queda pendiente de configuración.'})
  @ApiBody({type:CreateInstitution,examples:{minimal:{summary:'Solo nombre',value:{name:'Unidad Educativa Ejemplo'}},
    full:{summary:'Ficha completa sin logo',value:{name:'Unidad Educativa Ejemplo',sie:'00123',active:true,
      department:'Cochabamba',town:'Sacaba',address:'Calle Ejemplo'}}}})
  @ApiResponse({status:201,description:'Institución registrada con su ID y revisión.'})
  @ApiResponse({status:409,description:'El código SIE ya está registrado.'})
  create(@Credential() header:string,@Body() body:CreateInstitution) {
    return this.service.save(header,body);
  }

  @Put(':id') @ApiHeader(client)
  @ApiOperation({summary:'Editar la ficha completa o cambiar su estado',description:'Incluye el estado y la revisión actual. Omitir un campo opcional elimina su valor.'})
  @ApiResponse({status:409,description:'SIE duplicado o revisión antigua.'})
  update(@Credential() header:string,@Param() target:InstitutionId,@Body() body:EditInstitution) {
    return this.service.save(header,body,{id:target.id,revision:body.revision});
  }
}
