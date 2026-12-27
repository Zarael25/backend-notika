import { Body, Controller, Get, Header, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsInt, Matches, Max, Min } from 'class-validator';
import { Credential } from '../auth/transport';
import { InstitutionId } from '../institutions/institution.dto';
import { PeriodsService } from './periods.service';

class YearPath extends InstitutionId {
  @ApiProperty({example:'2026'}) @Matches(/^[1-9]\d{3}$/) year!:string;
}
class NewYear {
  @ApiProperty({example:2026,minimum:1000,maximum:9999})
  @IsInt() @Min(1000) @Max(9999) academicYear!:number;
}
class Selection extends NewYear {
  @ApiProperty({example:2,minimum:1,maximum:3}) @IsInt() @Min(1) @Max(3) ordinal!:number;
  @ApiProperty({description:'Revisión obtenida de GET years'}) @IsInt() @Min(0) revision!:number;
}
const client={name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}};

@ApiTags('Gestiones y trimestres')
@ApiCookieAuth('web')
@ApiResponse({status:400,description:'Parámetros inválidos.'})
@ApiResponse({status:403,description:'La operación no está autorizada.'})
@ApiResponse({status:404,description:'Institución o gestión no disponible.'})
@ApiResponse({status:409,description:'Gestión duplicada, revisión antigua o calendario inconsistente.'})
@Controller('institutions/:id')
export class PeriodsController {
  constructor(private readonly service:PeriodsService) {}

  @Get('years') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar las gestiones, los tres trimestres y su disponibilidad para el estudiante'})
  list(@Credential() header:string,@Param() target:InstitutionId) {
    return this.service.list(header,target.id);
  }

  @Get('years/:year') @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar una gestión por su año'})
  detail(@Credential() header:string,@Param() target:YearPath) {
    return this.service.list(header,target.id,Number(target.year));
  }

  @Post('years') @ApiHeader(client)
  @ApiOperation({summary:'Crear una gestión con tres trimestres. Solo la primera se activa automáticamente.'})
  create(@Credential() header:string,@Param() target:InstitutionId,@Body() body:NewYear) {
    return this.service.save(header,target.id,body.academicYear);
  }

  @Put('current-period') @ApiHeader(client)
  @ApiOperation({summary:'Confirmar el periodo de inicio y bloquear los trimestres posteriores para estudiantes'})
  activate(@Credential() header:string,@Param() target:InstitutionId,@Body() body:Selection) {
    return this.service.save(header,target.id,body.academicYear,body);
  }
}
