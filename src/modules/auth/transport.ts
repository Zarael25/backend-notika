import { createParamDecorator, ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';

export const origins = ['http://127.0.0.1:3000','http://127.0.0.1:4000'];
export const cookieName = 'notika_web';
export const cookieOptions = () => ({
  httpOnly: true, sameSite: 'strict' as const, path: '/api/v1',
  secure: process.env.APP_ENV !== 'development' || process.env.NODE_ENV === 'production',
});
export interface CookieResponse {
  cookie(name:string,value:string,options:ReturnType<typeof cookieOptions> & {expires:Date}):void;
  clearCookie(name:string,options:ReturnType<typeof cookieOptions>):void;
}

export function verifyWebRequest(req: IncomingMessage) {
  const { origin } = req.headers;
  if (origin !== undefined && !origins.includes(origin)) throw new ForbiddenException();
  if (!['GET','HEAD'].includes(req.method ?? '') &&
      req.headers['x-notika-client'] !== 'web') throw new ForbiddenException();
}

export const WebRequest = createParamDecorator((_,ctx:ExecutionContext) => {
  verifyWebRequest(ctx.switchToHttp().getRequest());
});

export const Credential = createParamDecorator((_,ctx:ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<IncomingMessage>();
  const bearer = req.headers.authorization;
  if (bearer !== undefined) {
    if (!/^Bearer [a-f0-9]{24}\.[a-f0-9]{64}$/i.test(bearer)) throw new UnauthorizedException();
    return bearer;
  }
  const cookies = (req.headers.cookie ?? '').split(';').map(x=>x.trim())
    .filter(x=>x.startsWith(cookieName+'='));
  if (!cookies.length) return '';
  if (cookies.length !== 1) throw new UnauthorizedException();
  verifyWebRequest(req);
  return 'Cookie ' + cookies[0].slice(cookieName.length+1);
});
