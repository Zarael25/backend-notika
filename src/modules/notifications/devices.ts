import { mobileFailure } from './mobile-audit';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get,
  Header, Injectable, Put, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, Matches, ValidateIf } from 'class-validator';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { Credential } from '../auth/transport';
import { record } from '../audit/record';

export const expoToken=/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{1,256}\]$/;
class DeviceInput {
  @ApiProperty({enum:['android','ios']}) @IsIn(['android','ios']) platform!:'android'|'ios';
  @ApiProperty({description:'Permiso del sistema y preferencia de la aplicación habilitados.'})
  @IsBoolean() pushEnabled!:boolean;
  @ApiPropertyOptional({description:'Token de Expo. Solo se admite al habilitar push.'})
  @ValidateIf((_,value)=>value!==undefined) @Matches(expoToken) pushToken?:string;
}

@Injectable()
export class DeviceService {
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService){}

  async status(header:string){
    const {user,scope}=await this.auth.authenticate(header);
    if(user.session.channel!=='mobile' || !scope.membershipId || scope.systemRole)throw new ForbiddenException();
    const device=user.session.pushDeviceId && await this.db.models.devices.findOne({
      _id:user.session.pushDeviceId,userId:user._id,active:true,pushEnabled:true,
    }).select('platform');
    return device?{pushEnabled:true,platform:device.platform}:{pushEnabled:false};
  }

  async change(header:string,input?:DeviceInput){
    const actor=await this.auth.authenticate(header);
    try{
      return await this.update(actor,input);
    }catch(error){
      await mobileFailure(this.db,actor,input?'device.update':'device.remove',error);
      throw error;
    }
  }

  private async update(actor:Awaited<ReturnType<AuthService['authenticate']>>,input?:DeviceInput){
    const {user,scope,tokenHash}=actor;
    if(user.session.channel!=='mobile' || !scope.membershipId || scope.systemRole)throw new ForbiddenException();
    if(input && (input.pushEnabled!==!!input.pushToken || (input.pushToken && !expoToken.test(input.pushToken))))
      throw new BadRequestException();
    const userId=user._id;
    const m=this.db.models;
    // The unique MongoDB primary key serializes simultaneous claims of the same token.
    const token=input?.pushToken;
    const next=token?new Types.ObjectId(createHash('sha256').update(token).digest().subarray(0,12)):undefined;
    try{
      return await this.db.transaction(async session=>{
        const current=await m.users.findOne({_id:userId,active:true,'session.tokenHash':tokenHash,
          'session.channel':'mobile','session.expiresAt':{$gt:new Date()}}).select('+session').session(session);
        if(!current)throw new UnauthorizedException();
        const previous=current.session.pushDeviceId;
        if(next && token && input){
          const existing=await m.devices.findOne({_id:next}).session(session);
          if(existing?.active && String(existing.userId)!==String(userId)){
            const other=await m.users.findOne({_id:existing.userId,active:true,'session.pushDeviceId':next,
              'session.refreshExpiresAt':{$gt:new Date()}}).session(session);
            if(other)throw new ConflictException();
          }
          const same=existing?.active && existing.pushEnabled && existing.platform===input.platform &&
            String(previous)===String(next) && String(existing.userId)===String(userId);
          await m.devices.updateOne({_id:next},{$set:{userId,platform:input.platform,active:true,
            pushEnabled:true,pushToken:token,registeredAt:same && existing.registeredAt?existing.registeredAt:new Date()}},{upsert:true,runValidators:true,session});
        }
        // A new login replaces the previous mobile session. Retire old registrations too.
        await m.devices.updateMany({userId,active:true,...(next?{_id:{$ne:next}}:{})},
          {$set:{active:false,pushEnabled:false},$unset:{pushToken:1}},{session});
        const result=await m.users.updateOne({_id:userId,'session.tokenHash':tokenHash},
          next?{$set:{'session.pushDeviceId':next}}:{$unset:{'session.pushDeviceId':1}},{session});
        if(!result.matchedCount)throw new UnauthorizedException();
        const action=!input?'device.remove':!next?'device.disable':previous?'device.renew':'device.register';
        await record(this.db,{actorUserId:userId,actorRole:'student',action,status:'success',
          target:{collection:'users',documentId:userId}},session);
        return {pushEnabled:!!next,...(input?{platform:input.platform}:{})};
      });
    }catch(error){
      if((error as {code?:number}).code===11000)throw new ConflictException();
      throw error;
    }
  }
}

@ApiBearerAuth()
@ApiTags('Dispositivo del estudiante')
@Controller('devices/current')
export class DeviceController {
  constructor(private readonly devices:DeviceService){}

  @Get() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Consultar si esta sesión móvil tiene avisos activos'})
  status(@Credential() header:string){return this.devices.status(header);}

  @Put() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Registrar, renovar o desactivar el token de la sesión móvil'})
  save(@Credential() header:string,@Body() input:DeviceInput){return this.devices.change(header,input);}

  @Delete() @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Dar de baja el dispositivo sin borrar mensajes'})
  remove(@Credential() header:string){return this.devices.change(header);}
}
