import { Body, Controller, Get, Header, Res, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Credential, WebRequest, cookieName, cookieOptions } from './transport';
import type { CookieResponse } from './transport';
import { ApiBearerAuth, ApiCookieAuth, ApiHeader, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';
import { AuthService } from './auth.service';

import { Password } from './password.dto';
class WebLogin extends Password {
  @ApiProperty() @IsString() @Length(1, 100) @Matches(/\S/)
  username!: string;
}
class MobileLogin {
  // Initial credentials may be shorter. Replacement passwords still use Password.
  @ApiProperty({format:'password',writeOnly:true,minLength:1,maxLength:128})
  @IsString() @Length(1,128) @Matches(/\S/)
  password!: string;

  @ApiProperty() @IsString() @Length(1, 100) @Matches(/\S/)
  identityNumber!: string;
}
class Refresh {
  @ApiProperty({format:'password',writeOnly:true})
  @IsString() @Matches(/^r\.[a-f0-9]{24}\.[a-f0-9]{64}$/)
  refreshToken!: string;
}
class Student {
  @ApiProperty() @Matches(/^EST-\d{1,20}$/)
  studentCode!: string;
}

@ApiTags('Cuentas y sesiones')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('web/login') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiHeader({name:'X-Notika-Client',required:true,schema:{type:'string',default:'web'}})
  @ApiOperation({summary:'Abrir sesión web mediante cookie HttpOnly durante 8 horas'})
  async web(@Body() input: WebLogin, @WebRequest() _: void, @Res({passthrough:true}) response: CookieResponse) {
    const {accessToken,channel,expiresAt} = await this.auth.login('web',input.username,input.password);
    response.cookie(cookieName,accessToken,{...cookieOptions(),expires:expiresAt});
    return {channel,expiresAt};
  }

  @Post('mobile/refresh') @HttpCode(200) @Header('Cache-Control','no-store')
  @ApiOperation({summary:'Renovar una sola vez y sustituir ambos tokens sin ampliar el plazo de 30 días'})
  refresh(@Body() input: Refresh) {
    return this.auth.refresh(input.refreshToken);
  }

  @Post('mobile/login') @HttpCode(200) @Header('Cache-Control','no-store')
  mobile(@Body() input: MobileLogin) {
    return this.auth.login('mobile', input.identityNumber, input.password);
  }

  @Get('me') @ApiCookieAuth('web') @ApiBearerAuth() @Header('Cache-Control','no-store')
  me(@Credential() header: string) { return this.auth.me(header); }

  @Post('logout') @ApiCookieAuth('web') @HttpCode(204) @ApiBearerAuth()
  async logout(@Credential() header: string, @Res({passthrough:true}) response: CookieResponse) {
    if (header.startsWith('Cookie ')) response.clearCookie(cookieName,cookieOptions());
    await this.auth.logout(header);
  }

  @Put('students/:studentCode/password') @HttpCode(204) @ApiCookieAuth('web')
  reset(@Credential() header: string, @Param() student: Student, @Body() input: Password) {
    return this.auth.setStudentPassword(header, student.studentCode, input.password);
  }
}
