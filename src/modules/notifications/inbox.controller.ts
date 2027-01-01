import { Body, Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsMongoId, ValidateIf } from 'class-validator';
import { Credential } from '../auth/transport';
import { InboxService } from './inbox.service';

class SubjectFilter {
  @ApiPropertyOptional({description:'Materia de la lista filtrada.'})
  @ValidateIf((_,v)=>v!==undefined) @IsMongoId() subjectId?:string;
}

class InboxFilter extends SubjectFilter {
  @ApiPropertyOptional({description:'Trimestre habilitado. Por defecto se usa el vigente.'})
  @ValidateIf((_,v)=>v!==undefined) @IsMongoId() periodId?:string;

}

class ReadSelection extends SubjectFilter {
  @ApiProperty({description:'Trimestre de la lista consultada.'})
  @IsMongoId() periodId!:string;

  @ApiProperty({type:[String],minItems:1,maxItems:500,uniqueItems:true})
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique()
  @IsMongoId({each:true}) notificationIds!:string[];
}

@ApiTags('Bandeja del estudiante')
@ApiBearerAuth()
@ApiResponse({status:401,description:'Sesión vencida o ausente.'})
@ApiResponse({status:403,description:'La cuenta, el canal o el trimestre no están habilitados.'})
@Controller('notifications')
export class InboxController {
  constructor(private readonly inbox:InboxService){}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Mis avisos y comunicados del trimestre, con filtro opcional de materia'})
  @ApiResponse({status:200,description:'items, unreadCount de la selección y periodUnreadCount de todo el trimestre. gradeTarget solo para inscripciones vigentes.'})
  list(@Credential() header:string,@Query() filter:InboxFilter){
    return this.inbox.list(header,filter);
  }

  @Post('read') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Marcar como leídos uno o varios mensajes de mi lista'})
  @ApiResponse({status:200,description:'Lista actualizada y markedCount. La primera fecha de lectura se conserva.'})
  @ApiResponse({status:404,description:'Algún aviso no pertenece a la selección. No se marca ninguno.'})
  read(@Credential() header:string,@Body() input:ReadSelection){
    return this.inbox.list(header,input,input.notificationIds);
  }
}
