import type {ClientSession} from 'mongoose';
import type {syncPreview} from '../sheets/preview';
import {Controller,ForbiddenException,Get,Header} from '@nestjs/common';
import {AuthService} from '../auth/auth.service';
import {Credential} from '../auth/transport';
import {DatabaseService} from '../../database/database.service';

export function reviewDue(settings:{automationEnabled:boolean;reviewTime:string;timeZone:string},now:Date){
  if(!settings.automationEnabled || settings.timeZone!=='America/La_Paz' || settings.reviewTime!=='20:00')return false;
  const time=new Intl.DateTimeFormat('en-GB',{timeZone:'America/La_Paz',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return time.format(now)>=settings.reviewTime;
}

@Controller('institutions/reviews')
export class DailyController{
  constructor(private readonly db:DatabaseService,private readonly auth:AuthService){}
  @Get('daily') @Header('Cache-Control','no-store')
  scheduled(@Credential() header:string){return this.catalog(header,false);}

  @Get('trial') @Header('Cache-Control','no-store')
  trial(@Credential() header:string){return this.catalog(header,true);}

  private async catalog(header:string,trial:boolean){
    const {user,scope}=await this.auth.authenticate(header);
    if(user.session.channel!=='web' || scope.systemRole!=='owner')throw new ForbiddenException();
    const m=this.db.models,now=new Date();
    const schools=await m.institutions.find({active:true},'name settings');
    const groups=[];
    for(const school of schools){
      const year=school.settings.activeAcademicYear;
      if(!year || (!trial && !reviewDue(school.settings,now)))continue;
      const periods=await m.periods.find({institutionId:school._id,academicYear:year,sheetFileId:{$exists:true}});
      for(const period of periods){
        const links=period.sheetDestinations??[];
        for(const classId of new Set<string>(links.map((d:{classId:unknown})=>String(d.classId)))){
          const tabs=links.filter((d:{classId:unknown})=>String(d.classId)===classId).map((d:{tabTitle:string})=>d.tabTitle);
          groups.push({id:school.id,year,classId,ordinal:period.ordinal,fileId:period.sheetFileId,
            name:[school.name,year,period.ordinal+'.º trimestre',tabs.join(' / ')].join(' · ')});
        }
      }
    }
    return {trial,enabled:schools.some(x=>x.settings.automationEnabled),groups};
  }
}

type View=ReturnType<typeof syncPreview>;
export function dailySummary(view:View){
  const cells=view.students.flatMap(student=>student.cells);
  const changes=view.students.flatMap(student=>student.cells.flatMap((c,i)=>c.decision==='pending'?
    [{student:student.name,tab:student.tab,activity:view.activities[i].code,previous:c.published,current:c.current,proposal:c.proposal}]:[]));
  return {classId:view.classId,ordinal:view.ordinal,fileId:view.fileId,pending:changes.length,
    conflicts:cells.filter(c=>c.status==='conflict' && c.decision!=='syncing').length,
    approved:cells.filter(c=>c.decision==='approved').length,verifying:cells.filter(c=>c.decision==='syncing').length,changes};
}

export async function attachTrace(m:DatabaseService['models'],s:ClientSession,book:Parameters<typeof syncPreview>[2],view:View){
  const ids=book.students.flatMap(student=>student.cells.flatMap(c=>c.gradeId?[c.gradeId]:[]));
  const events=await m.gradeHistory.find({gradeId:{$in:ids}},'gradeId revision sequence action createdAt actorRole')
    .sort({revision:-1,sequence:-1}).session(s);
  const attempts=await m.syncAttempts.find({gradeId:{$in:ids}},'gradeId revision status startedAt').session(s);
  view.students.forEach((student,i)=>student.cells.forEach((c,j)=>{
    const id=book.students[i].cells[j].gradeId;
    if(!id)return;
    const trace=events.filter(h=>String(h.gradeId)===id).map(h=>({revision:h.revision,at:h.createdAt,action:h.action,role:h.actorRole}));
    for(const a of attempts)if(String(a.gradeId)===id && a.startedAt)
      trace.push({revision:a.revision,at:a.startedAt,action:'sync.'+a.status,role:'owner'});
    Object.assign(c,{trace:trace.sort((a,b)=>b.at.getTime()-a.at.getTime()).slice(0,30)});
  }));
}
