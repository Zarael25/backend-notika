// Optional cross-project test. Build both projects first. No persistent accounts or courses.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import mongoose from 'mongoose';
import {withDev} from './dev-data.mjs';
import {createApp} from '../dist/main.js';
import {SubjectsService} from '../dist/modules/subjects/subjects.service.js';
import {listSubjects,saveSubject,toggleSubject,SubjectConflict} from '../../frontend-web-notika/src/modules/subjects/api.ts';
import {TeachersService} from '../dist/modules/teachers/teachers.service.js';
import {listTeachers,saveTeacher,toggleTeacher,ChangedTeacher} from '../../frontend-web-notika/src/modules/teachers/api.ts';
import {CoursesService} from '../dist/modules/courses/courses.service.js';
import {listCourses, saveCourse} from '../../frontend-web-notika/src/modules/courses/api.ts';

const webRoot=new URL('../../frontend-web-notika/',import.meta.url);
const next=createRequire(new URL('package.json',webRoot))('next');
const objectId=()=>new mongoose.Types.ObjectId();
const rollback=new Error('rollback');
const school=objectId(), other=objectId(), actor=objectId();
const id=String(school);
const token=actor+'.'+randomBytes(32).toString('hex');

await withDev(async connection=>{
  const nest=await createApp();
  const courses=nest.get(CoursesService);
  const db={models:connection.models};
  // Only the tested services use a fixture principal in this isolated process.
  courses.db=db;
  courses.auth={authenticate:async credential=>{
    assert.equal(credential,'Cookie '+token);
    return {user:{_id:actor,session:{channel:'web'}},scope:{systemRole:'owner'}};
  }};
  const teachers=nest.get(TeachersService);
  teachers.db=db;
  teachers.auth=courses.auth;
  const subjects=nest.get(SubjectsService);
  subjects.db=db;
  subjects.auth=courses.auth;
  nest.use((req,res,next)=>{
    const allowed=[school,other].some(key=>['/years/','/teachers','/subjects'].some(path=>req.path.startsWith('/api/v1/institutions/'+key+path)));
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
    const route=origin+'/api/institutions?resource=courses&id='+id+'&year=2026';
    const headers={cookie:'notika_panel='+token,origin,'x-notika-client':'web'};
    assert.equal((await http(route)).status,401);
    assert.equal((await http(route,{method:'POST',headers:{...headers,origin:'https://invalid.example'}})).status,403);
    // Only supply browser context for calls made by the actual frontend client.
    globalThis.fetch=(url,options)=>typeof url==='string' && url.startsWith('/api/institutions?')
      ? http(origin+url,{...options,headers:{...options.headers,origin,cookie:headers.cookie}})
      : http(url,options);
    await assert.rejects(connection.transaction(async session=>{
      db.transaction=work=>work(session);
      const m=connection.models;
      await m.institutions.insertMany([school,other].map(_id=>({_id,name:'Escuela de prueba',active:true,
        settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false,activeAcademicYear:2026},
        revision:1})),{session,ordered:true});
      // Teachers belong to the institution and can be registered before the first year.
      assert.deepEqual(await listTeachers(id),[]);
      const teacher=await saveTeacher(id,'  Ana   Prado  ');
      assert.equal(teacher.displayName,'Ana Prado');
      assert.equal(teacher.revision,1);
      assert.equal(teacher.active,true);
      assert.equal('userId' in teacher,false);
      const sameName=await saveTeacher(id,'Ana Prado');
      assert.notEqual(teacher.id,sameName.id);
      const teacherRoute=origin+'/api/institutions?resource=teachers&id='+id+'&teacher='+teacher.id;
      assert.deepEqual(await (await http(teacherRoute,{headers})).json(),teacher);
      assert.deepEqual(await listTeachers(String(other)),[]);
      assert.equal((await http(teacherRoute.replace(id,String(other)),{headers})).status,404);
      await assert.rejects(saveTeacher(String(other),'Otra ficha',teacher),/disponible/);
      const renamed=await saveTeacher(id,'Ana Prado López',teacher);
      assert.equal(renamed.revision,2);
      await assert.rejects(toggleTeacher(teacher),ChangedTeacher);
      const inactive=await toggleTeacher(renamed);
      assert.equal(inactive.active,false);
      await assert.rejects(saveTeacher(id,'Ficha obsoleta',renamed),ChangedTeacher);
      const restored=await toggleTeacher(inactive);
      assert.equal(restored.id,teacher.id);
      assert.equal(restored.active,true);
      assert.equal(restored.revision,4);
      assert.deepEqual(await saveTeacher(id,restored.displayName,restored),restored);
      assert.equal((await listTeachers(id)).length,2);
      assert.equal(await m.teachers.countDocuments({institutionId:school,userId:{$exists:true}}).session(session),0);
      const teacherEvents=await m.auditEvents.find({institutionId:school,'target.collection':'teachers'})
        .sort({_id:1}).session(session).lean();
      assert.deepEqual(teacherEvents.map(row=>row.action),['teacher.create','teacher.create','teacher.update',
        'teacher.deactivate','teacher.reactivate']);
      assert.deepEqual(await listSubjects(id),[]);
      const subject=await saveSubject(id,' Diseño   Gráfico ','#ab35cd');
      assert.equal(subject.name,'Diseño Gráfico');
      assert.equal(subject.color,'#AB35CD');
      assert.deepEqual(await listSubjects(String(other)),[]);
      const detailUrl=origin+'/api/institutions?resource=subjects&id='+id+'&subject='+subject.id;
      assert.equal((await http(detailUrl.replace(id,String(other)),{headers})).status,404);
      const editedSubject=await saveSubject(id,'Diseño Gráfico','#2563EB',subject);
      assert.equal(editedSubject.revision,2);
      await assert.rejects(toggleSubject(subject),SubjectConflict);
      const disabled=await toggleSubject(editedSubject);
      assert.equal(disabled.active,false);
      const enabled=await toggleSubject(disabled);
      assert.equal(enabled.active,true);
      assert.equal(enabled.color,'#2563EB');
      assert.deepEqual(await (await http(detailUrl,{headers})).json(),enabled);
      const otherSubject=await saveSubject(String(other),'Diseño Gráfico','#2563EB');
      assert.notEqual(otherSubject.id,subject.id);
      assert.equal(await m.auditEvents.countDocuments({institutionId:school,'target.collection':'subjects'}).session(session),4);
      await m.periods.insertMany([school,other].flatMap(institutionId=>[2026,2027].flatMap(academicYear=>
        [1,2,3].map(ordinal=>({institutionId,academicYear,ordinal,isCurrent:ordinal===1})))),{session,ordered:true});
      const list=()=>listCourses(id,'2026');
      assert.deepEqual(await list(),[]);
      const fields={level:'Secundaria',grade:3,group:' a ',shift:'Mañana'};
      const first=await saveCourse(id,'2026',fields);
      assert.equal(first.group,'A');
      assert.equal(first.enrollmentCount,0);
      assert.deepEqual(await listCourses(id,'2027'),[]);
      assert.deepEqual(await listCourses(String(other),'2026'),[]);
      const detail=route+'&course='+first.id;
      assert.equal((await http(detail.replace(id,String(other)),{headers})).status,404);
      assert.equal((await http(detail.replace('year=2026','year=2027'),{headers})).status,404);
      await assert.rejects(saveCourse(id,'2026',{...fields,level:'Inicial'}),/Revisa el nivel/);
      const second=await saveCourse(id,'2026',{...fields,shift:'Tarde'});
      const raw=await http(process.env.NOTIKA_API_URL+'/institutions/'+id+'/years/2026/courses',{
        method:'POST',headers:{cookie:'notika_web='+token,'X-Notika-Client':'web','content-type':'application/json'},
        body:JSON.stringify({grade:3,section:'B-1',shift:'night',level:'secondary'}),
      });
      assert.equal(raw.status,201);
      const third=(await list()).find(row=>row.group==='B-1');
      assert.equal(third.shift,'Noche');
      const edited=await saveCourse(id,'2026',{grade:4,level:'Primaria',group:third.group,shift:third.shift},third.id);
      assert.equal(edited.grade,4);
      for (const active of [false,true]) {
        const saved=await saveCourse(id,'2026',{active},first.id);
        assert.equal(saved.active,active);
        assert.equal((await (await http(detail,{headers})).json()).active,active);
        assert.equal((await list()).filter(row=>row.active).length,active?3:2);
      }
      assert.equal((await list()).find(row=>row.id===second.id).shift,'Tarde');
      assert.equal(await m.auditEvents.countDocuments({institutionId:school,actorUserId:actor,'target.collection':'courses'}).session(session),6);
      await assert.rejects(saveCourse(id,'2026',fields),/curso ya existe/);
      throw rollback;
    }),error=>{if(error!==rollback) throw error;return true;});
    // Each duplicate key error aborts its own transaction.
    await assert.rejects(connection.transaction(async session=>{
      db.transaction=work=>work(session);
      const m=connection.models;
      await m.institutions.insertMany([school,other].map(_id=>({_id,name:'Escuela de prueba',active:true,
        settings:{timeZone:'America/La_Paz',reviewTime:'20:00',automationEnabled:false,activeAcademicYear:2026},
        revision:1})),{session,ordered:true});
      await toggleSubject(await saveSubject(id,'Diseño Gráfico','#7C3AED'));
      await assert.rejects(saveSubject(id,'DISEÑO GRAFICO','#F50505'),SubjectConflict);
      throw rollback;
    }),error=>{if(error!==rollback) throw error;return true;});
    for (const name of ['institutions','teachers','subjects','courses','periods','auditEvents']) {
      const field=name==='institutions'?'_id':'institutionId';
      assert.equal(await connection.models[name].countDocuments({[field]:{$in:[school,other]}}),0);
    }
    console.log('PASS: subjects, teachers and courses / web client / Next / Nest / Atlas. Fixtures rolled back.');
  } finally {
    globalThis.fetch=http;
    web.close();
    await app.close();
    await nest.close();
  }
}).catch(error=>{
  console.error(error.name,error.code,error.status,error.stack?.split('\n').filter(line=>line.includes('test-courses-web')));
  process.exitCode=1;
});
