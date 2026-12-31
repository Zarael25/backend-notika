import {sendGrades} from '../sheets/send';
import {readSnapshot} from '../sheets/preview';
import { readHeaders, writeHeaders } from '../sheets/header-grid';
import { readCodes, writeCodes } from '../sheets/codes';
import { loadWorkbook } from '../sheets/workbook';
import { inspectSheet, sheetsScope, spreadsheetId } from '../sheets/connection';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { record, type Event } from '../audit/record';
import { loadSubmissions } from './submissions';
import { loadWork } from './work';
import { classroomStudents } from './students';
import { Body, ConflictException, Controller, ForbiddenException, Get, Header, Injectable, Module, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { Credential } from '../auth/transport';
import { teacherCourses, GoogleAccessError } from './courses';
import { config, Google, TokenStore } from './google';

const nonce = () => randomBytes(32).toString('base64url');
type Flow = { sheets:boolean; session:string; until:number; verifier:string; state:string; ticket?:string; code?:string; cancelled?:boolean };

@Injectable()
export class ClassroomService {
  private flow?: Flow;
  private busy = false;
  private google = new Google();
  private store = new TokenStore();
  private sheets=false;
  private access?: { token:string; until:number };
  constructor(private auth:AuthService,private db:DatabaseService) {}

  private async owner(header:string) {
    if (!header.startsWith('Cookie ')) throw new ForbiddenException();
    const { user, scope, tokenHash } = await this.auth.authenticate(header);
    if (scope.systemRole !== 'owner' || user.session.channel !== 'web') throw new ForbiddenException();
    return tokenHash;
  }

  callback(state:unknown,code:unknown,error:unknown) {
    const flow = this.flow;
    if (!flow || flow.until <= Date.now() || flow.ticket || state !== flow.state) return 'invalid';
    flow.ticket = nonce();
    flow.cancelled = error === 'access_denied';
    if (!error && typeof code === 'string' && code.length < 4096) flow.code = code;
    return flow.ticket;
  }

  private cache(data:{access_token:string;expires_in:number;scope?:string}) {
    this.sheets=data.scope?.split(/\s+/).includes(sheetsScope)===true;
    this.access = {token:data.access_token,until:Date.now()+1000*(Math.min(data.expires_in,3600)-60)};
  }

  async accessToken() {
    if (this.access && this.access.until > Date.now()) return this.access.token;
    const refresh_token = await this.store.read();
    if (!refresh_token) return;
    const result = await this.google.tokens({grant_type:'refresh_token',refresh_token});
    if (!result) {
      await this.store.clear();
      this.access = undefined;
      return;
    }
    if (result.refresh_token) await this.store.save(result.refresh_token);
    this.cache(result);
    return result.access_token;
  }

  async courses(header:string) {
    await this.owner(header);
    for (let attempt=0;attempt<2;attempt++) {
      try {
        const token = await this.accessToken();
        if (!token) return {status:'offline' as const,courses:[]};
        return {status:'ready' as const,courses:await teacherCourses(token)};
      } catch (error) {
        if (error instanceof GoogleAccessError && error.status === 401) {
          this.access = undefined;
          continue;
        }
        if (error instanceof GoogleAccessError && error.status === 403)
          return {status:'denied' as const,courses:[]};
        throw new ServiceUnavailableException();
      }
    }
    return {status:'denied' as const,courses:[]};
  }

  private async read<T>(operation:(token:string)=>Promise<T>):Promise<T> {
    for(let attempt=0;attempt<2;attempt++){
      const token=await this.accessToken().catch(()=>{throw new ServiceUnavailableException();});
      if(!token) throw new ConflictException();
      try {
        return await operation(token);
      } catch(error) {
        if(error instanceof GoogleAccessError){
          if(error.status===401){
            if(this.access?.token===token) this.access=undefined;
            if(!attempt) continue;
          }
          if([401,403,404].includes(error.status)) throw new ConflictException();
        }
        throw new ServiceUnavailableException();
      }
    }
    throw new ServiceUnavailableException();
  }

  async sendApproved(header:string,fileId:string,rows:Parameters<typeof sendGrades>[2]){
    await this.owner(header);
    const token=await this.accessToken();
    if(!token || !this.sheets)throw new ConflictException();
    return sendGrades(token,fileId,rows);
  }

  async sheetSnapshot(header:string,fileId:string,links:Parameters<typeof readSnapshot>[2]){
    await this.owner(header);
    return this.read(token=>{
      if(!this.sheets)throw new GoogleAccessError(403);
      return readSnapshot(token,fileId,links);
    });
  }

  async headerGrid(header:string,fileId:string,tabs:Parameters<typeof readHeaders>[2]){
    await this.owner(header);
    return this.read(token=>{
      if(!this.sheets)throw new GoogleAccessError(403);
      return readHeaders(token,fileId,tabs);
    });
  }

  async fillHeaders(header:string,fileId:string,changes:Parameters<typeof writeHeaders>[2]){
    await this.owner(header);
    const token=await this.accessToken();
    if(!token || !this.sheets)throw new ConflictException();
    try{await writeHeaders(token,fileId,changes);}
    catch{throw new ConflictException({code:'unverified'});}
  }

  async codeGrid(header:string,scope:Parameters<typeof readCodes>[1]){
    await this.owner(header);
    return this.read(token=>{
      if(!this.sheets)throw new GoogleAccessError(403);
      return readCodes(token,scope);
    });
  }

  async fillCodes(header:string,fileId:string,rows:Parameters<typeof writeCodes>[2]){
    await this.owner(header);
    const token=await this.accessToken();
    if(!token || !this.sheets)throw new ConflictException();
    try{await writeCodes(token,fileId,rows);}
    catch{throw new ConflictException({code:'unverified'});}
  }

  async workbook(header:string,id:string){
    await this.owner(header);
    return this.read(token=>{
      if(!this.sheets)throw new GoogleAccessError(403);
      return loadWorkbook(token,id);
    });
  }

  async work(header:string,courseId:string) {
    const catalog=await this.courses(header);
    if(!catalog.courses.some(c=>c.id===courseId && c.courseState==='ACTIVE')) throw new ConflictException();
    return this.read(token=>loadWork(token,courseId));
  }

  async submissions(header:string,courseId:string,workId:string) {
    await this.owner(header);
    return this.read(token=>loadSubmissions(token,courseId,workId));
  }

  async students(header:string,courseId:string) {
    const catalog=await this.courses(header);
    if(!catalog.courses.some(c=>c.id===courseId && c.courseState==='ACTIVE')) throw new ConflictException();
    return this.read(token=>classroomStudents(token,courseId));
  }

  async panel(header:string,action:string,ticket?:unknown) {
    const {user,scope}=await this.auth.authenticate(header);
    const valid=typeof action==='string' && ['start','startSheets','checkSheet','finish','disconnect','courses','status'].includes(action);
    const event:Omit<Event,'status'>={actorUserId:user._id,actorRole:scope.systemRole??'student',
      action:valid?'classroom.'+action:'classroom.invalid',target:{collection:'users',documentId:user._id}};
    if(!valid || !header.startsWith('Cookie ') || scope.systemRole!=='owner' || user.session.channel!=='web'){
      await record(this.db,{...event,status:'denied'});
      throw new ForbiddenException();
    }
    try {
      const result=action==='courses'?await this.courses(header):await this.run(header,action,ticket);
      const outcome='status' in result?result.status:'started';
      const status=outcome==='forbidden' || outcome==='denied' || outcome?.startsWith('missing')?'denied':
        ['disabled','notFound','badTab','expired'].includes(outcome) || outcome==='invalid' || outcome==='cancelled' || outcome==='unverified' || (action==='courses' && outcome==='offline')?'failed':'success';
      await record(this.db,{...event,status});
      return result;
    } catch(error) {
      await record(this.db,{...event,status:error instanceof ForbiddenException?'denied':'failed'});
      throw error;
    }
  }

  async run(header:string, action:string, ticket?:unknown) {
    const session = await this.owner(header);
    if (this.busy) throw new ConflictException();
    this.busy = true;
    try {
      const {client_id,redirect_uri,email,scopes} = config();
      if(action==='checkSheet'){
        const input=ticket as {url?:unknown;tab?:unknown};
        const id=spreadsheetId(input?.url),tab=input?.tab;
        if(!id || typeof tab!=='string' || !tab.trim() || tab.length>100 || /[\x00-\x1f]/.test(tab))return {status:'invalid'};
        for(let attempt=0;attempt<2;attempt++){
          const token=await this.accessToken();
          if(!token || !this.sheets)return {status:'missingSheets'};
          const result=await inspectSheet(token,id,tab.trim());
          if(result.status!=='expired')return result;
          this.access=undefined;
        }
        return {status:'expired'};
      }
      if (action === 'status') {
        return await this.accessToken() ? {status:'connected',email,...(this.sheets?{sheets:true}:{})} : {status:'offline'};
      }
      if (action === 'disconnect') {
        this.flow = undefined;
        const token = await this.store.read();
        this.access = undefined;
        if (token) {
          await this.google.revoke(token);
          await this.store.clear();
        }
        return {status:'offline'};
      }
      if (action === 'start' || action==='startSheets') {
        const sheets=action==='startSheets';
        if (!sheets && await this.store.read()) return {status:'connected',email};
        const verifier = nonce(), state = nonce();
        this.flow = {sheets,session,verifier,state,until:Date.now()+600000};
        const params = new URLSearchParams({client_id,redirect_uri,state,login_hint:email,
          response_type:'code',access_type:'offline',prompt:'consent',scope:'openid email '+scopes+(sheets?' '+sheetsScope:''),
          code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
        return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+params};
      }
      const flow = this.flow;
      if (action !== 'finish' || !flow || !flow.ticket || flow.ticket !== ticket ||
          flow.session !== session || flow.until <= Date.now()) return {status:'invalid'};
      this.flow = undefined;
      if (flow.cancelled) return {status:'cancelled'};
      if (!flow.code) return {status:'invalid'};
      const result = await this.google.tokens({grant_type:'authorization_code',code:flow.code,
        redirect_uri,code_verifier:flow.verifier});
      if (!result?.refresh_token) return {status:'invalid'};
      const identity = await this.google.teacher(result.access_token,result.scope);
      if (identity !== 'verified') return {status:identity};
      if(flow.sheets && !result.scope?.split(/\s+/).includes(sheetsScope))return {status:'missingSheets'};
      if(await this.owner(header)!==session)return {status:'invalid'};
      await this.store.save(result.refresh_token);
      this.cache(result);
      return {status:'connected',email,...(this.sheets?{sheets:true}:{})};
    } catch {
      throw new ServiceUnavailableException();
    } finally {
      this.busy = false;
    }
  }
}

@Controller('classroom/oauth')
export class ClassroomController {
  constructor(private service:ClassroomService) {}
  @Post() @Header('Cache-Control','no-store')
  run(@Credential() header:string,@Body() input:{action:string;ticket?:string}) {
    return this.service.panel(header,input?.action,input?.ticket);
  }

  // A same-site document lets the panel keep its Strict session cookie.
  @Get('callback') @Header('Cache-Control','no-store') @Header('Referrer-Policy','no-referrer')
  @Header('Content-Type','text/html; charset=utf-8')
  @Header('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
  callback(@Query() query:Record<string,unknown>) {
    const ticket = this.service.callback(query.state,query.code,query.error);
    return '<!doctype html><title>Notika</title><script>location.replace("http://127.0.0.1:3000/importaciones#google='+ticket+'")</script>';
  }
}

@Module({imports:[AuthModule,DatabaseModule],controllers:[ClassroomController],providers:[ClassroomService],exports:[ClassroomService]})
export class ClassroomModule {}
