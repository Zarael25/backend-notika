// Optional cross-project test. Build both projects first. No persistent accounts or courses.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import mongoose from 'mongoose';
import {withDev} from './dev-data.mjs';
import {createApp} from '../dist/main.js';
import {ClassesService} from '../dist/modules/classes/classes.service.js';
import {StudentsService} from '../dist/modules/students/students.service.js';
import {EnrollmentsService} from '../dist/modules/enrollments/enrollments.service.js';
import {loadRoster} from '../../frontend-web-notika/src/modules/subjects/roster.ts';
import {saveProfile,updateAccount,listAccounts,getProfile} from '../../frontend-web-notika/src/modules/students/account-api.ts';
import {template,readStudentFile} from '../../frontend-web-notika/src/modules/students/student-excel.ts';
import {previewImport,confirmImport} from '../../frontend-web-notika/src/modules/students/preview.ts';
import {listAnnual,saveAnnual} from '../../frontend-web-notika/src/modules/enrollments/api.ts';

const webRoot=new URL('../../frontend-web-notika/',import.meta.url);
const next=createRequire(new URL('package.json',webRoot))('next');
const objectId=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
const school=objectId(), other=objectId(), actor=objectId();
const id=String(school);
const token=actor+'.'+randomBytes(32).toString('hex');

await withDev(async connection=>{
  const nest=await createApp();
  const db={models:connection.models};
  const auth={authenticate:async credential=>{
    assert.equal(credential,'Cookie '+token);
    return {user:{_id:actor,session:{channel:'web'}},scope:{systemRole:'owner'}};
  }};
  for(const Service of [StudentsService,EnrollmentsService,ClassesService]){
    const service=nest.get(Service);
    service.db=db;
    service.auth=auth;
  }
  nest.use((req,res,next)=>{
    const allowed=[school,other].some(key=>['/years/','/students'].some(path=>req.path.startsWith('/api/v1/institutions/'+key+path)));
    if (!allowed || req.headers.cookie!=='notika_web='+token) return res.sendStatus(403);
    next();
  });
  await nest.listen(0,'127.0.0.1');
  process.env.NOTIKA_API_URL=await nest.getUrl()+'/api/v1';
  const app=next({dev:false,dir:fileURLToPath(webRoot),hostname:'127.0.0.1'});
  const web=createServer(app.getRequestHandler());
  const http=globalThis.fetch;
  try {
    await app.prepare();
    await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+web.address().port;
    process.env.NOTIKA_WEB_ORIGIN=origin;
    const route=origin+'/api/institutions?resource=enrollments&id='+id+'&year=2026';
    const headers={cookie:'notika_panel='+token,origin,'x-notika-client':'web'};
    assert.equal((await http(route)).status,401);
    assert.equal((await http(route,{method:'POST',headers:{...headers,origin:'https://invalid.example'}})).status,403);
    // Only supply browser context for calls made by the actual frontend client.
    globalThis.fetch=(url,options)=>typeof url==='string' && url.startsWith('/api/institutions?')
      ? http(origin+url,{...options,headers:{...options.headers,origin,cookie:headers.cookie}})
      : http(url,options);
    const Excel=createRequire(new URL('package.json',webRoot))('exceljs');
    const identityNumber='TEST-'+objectId(),second='TEST-'+objectId();
    const field={displayName:'Prueba Uno',identityNumber,hasSingleSurname:true,email:'demo@example.com'};
    for(const mode of ['manual','excel']) {
      await assert.rejects(connection.transaction(async session=>{
        db.transaction=work=>work(session);
        const m=connection.models;
        const add=(model,docs)=>model.insertMany(docs,{session,ordered:true});
        const scope={institutionId:school,academicYear:2026};
        await add(m.institutions,[school,other].map(_id=>({_id,name:'Escuela ficticia',active:true,
          settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false,activeAcademicYear:2026}})));
        await add(m.periods,[1,2,3].map(ordinal=>({...scope,ordinal,isCurrent:ordinal===1})));
        const [a,b]=await add(m.courses,['A','B'].map(section=>({...scope,grade:3,section,level:'secondary',shift:'morning'})));
        const saved=await saveProfile(id,field,true);
        if(mode==='manual'){
          const edited=await saveProfile(id,{...field,displayName:'Prueba Dos'},true,saved);
          assert.equal(edited.studentCode,saved.studentCode);
          await assert.rejects(getProfile(String(other),saved.id),/disponible/);
          const disabled=await updateAccount(id,edited);
          assert.equal(disabled.active,false);
          const enabled=await updateAccount(id,disabled);
          await updateAccount(id,enabled,'Temporary-'+objectId());
          const [student]=await listAnnual(id,'2026');
          const [enrolled]=await saveAnnual(id,'2026',student,a.id,false);
          const [moved]=await saveAnnual(id,'2026',enrolled,b.id,true);
          assert.equal(moved.transfers.length,1);
          assert.equal(moved.courseId,b.id);
        } else {
          const course={id:a.id,grade:3,group:'A',active:true};
          const book=new Excel.Workbook();
          await book.xlsx.load(await template(course));
          book.worksheets[0].getRow(3).values=[1,'Prueba Uno',identityNumber,field.email,'',true];
          book.worksheets[0].getRow(4).values=[2,'Prueba Tres',second,'','','',false];
          const sheets=await readStudentFile(new File([await book.xlsx.writeBuffer()],'ficticio.xlsx'));
          const preview=()=>previewImport(id,'2026',course,sheets,sheets[0]);
          const lines=await preview();
          assert.deepEqual(lines.map(x=>x.status),['existing','new']);
          const outcomes=[];
          await confirmImport(id,'2026',a.id,lines,(_,r)=>outcomes.push(r.saved));
          assert.deepEqual(outcomes,[true,true]);
          assert.deepEqual((await preview()).map(x=>x.status),['enrolled','enrolled']);
          assert.equal((await listAccounts(id)).filter(x=>!x.active).length,1);
          const [subject]=await add(m.subjects,[{institutionId:school,name:'Materia ficticia'}]);
          const [teacher]=await add(m.teachers,[{institutionId:school,displayName:'Docente'}]);
          const group=await nest.get(ClassesService).create('Cookie '+token,id,2026,{subjectId:subject.id,
            teacherId:teacher.id,courseIds:[a.id,b.id]});
          const roster=input=>loadRoster(id,2026,group.id,a.id,input);
          const update=(row,action)=>roster({enrollmentId:row.enrollmentId,revision:row.revision,action,confirmed:true});
          const [first,secondStudent]=(await roster()).students;
          const batch=rows=>roster({students:rows.map(({enrollmentId,revision})=>({enrollmentId,revision})),confirmed:true});
          await assert.rejects(batch([first,{...secondStudent,revision:secondStudent.revision+1}]));
          assert.deepEqual((await roster()).students.map(s=>s.status),['unassigned','unassigned']);
          assert.deepEqual((await batch([first,secondStudent])).students.map(s=>s.status),['enrolled','enrolled']);
          const [current]=(await roster()).students;
          await update(current,'withdraw');
          const joined=(await update((await roster()).students[0],'enroll')).students[0];
          assert.equal(joined.status,'enrolled');
          assert.equal((await update(joined,'withdraw')).students[0].status,'unassigned');
        }
        const events=await m.auditEvents.find({institutionId:school}).session(session).lean();
        for(const action of mode==='manual'?['student.create','student.password','enrollment.transfer']:
          ['import.confirm','class.enroll','class.withdraw'])
          assert.ok(events.some(e=>e.action===action && e.status==='success'),action);
        assert.doesNotMatch(JSON.stringify(events),/TEST-|Temporary-|Prueba|example.com|identityNumber|passwordHash|xlsx|displayName/);
        throw rollback;
      }),error=>{if(error!==rollback) throw error;return true;});
      console.log('PASS M08',mode);
    }
    assert.equal(await db.models.users.countDocuments({identityNumber:{$in:[identityNumber,second]}}),0);
    assert.equal(await db.models.auditEvents.countDocuments({institutionId:school}),0);
  } finally {
    globalThis.fetch=http;
    web.close();
    await app.close();
    await nest.close();
  }
}).catch(error=>{
  console.error(error.name==="StrictModeError"?error.path:undefined,error.name,error.code,error.status,error.stack?.split('\n').filter(line=>line.includes('test-m08-web')));
  process.exitCode=1;
});
