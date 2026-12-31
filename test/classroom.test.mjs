import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClassroomService, ClassroomController } from '../dist/modules/classroom/classroom.js';
import { TokenStore } from '../dist/modules/classroom/google.js';

test('Classroom · sesión, consentimiento, cifrado, renovación y revocación', async t => {
  const dir = await mkdtemp(join(tmpdir(),'notika-oauth-'));
  const original = process.env;
  const scopes = ['courses','rosters','coursework.students','topics'].map(x =>
    'https://www.googleapis.com/auth/classroom.'+x+'.readonly').join(' ');
  process.env = {...original, GOOGLE_CLIENT_ID:'example', GOOGLE_CLIENT_SECRET:'test',
    GOOGLE_TOKEN_KEY:'a'.repeat(64), GOOGLE_TEACHER_EMAIL:'teacher@example.org',
    GOOGLE_REDIRECT_URI:'http://127.0.0.1:4000/api/v1/classroom/oauth/callback',
    GOOGLE_CLASSROOM_SCOPES:scopes};
  t.after(async()=>{process.env=original;await rm(dir,{recursive:true,force:true})});
  let role='owner', revoked=false, wrong=false, refresh=0, fail=false;
  const service = new ClassroomService({authenticate:async token=>({
    scope:{systemRole:role},user:{session:{channel:'web'}},tokenHash:token
  })});
  const path=join(dir,'test');
  service.store=new TokenStore(path);
  const controller=new ClassroomController(service);
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url.endsWith('userinfo')) return Response.json({email_verified:true,email:wrong?'other@example.org':'teacher@example.org'});
    if(url.endsWith('/revoke')) return new Response(null,{status:fail?503:200});
    assert.ok(url.endsWith('/token'));
    if(opts.body.has('refresh_token')) {
      refresh++;
      if(revoked) return Response.json({error:'invalid_grant'},{status:400});
    } else assert.ok(opts.body.get('code_verifier'));
    return Response.json({access_token:'temporary',refresh_token:'private-refresh',expires_in:3600,scope:scopes});
  });
  const run=(action,ticket)=>service.run('Cookie first',action,ticket);
  const start=async()=>new URL((await run('start')).url).searchParams.get('state');
  await assert.rejects(service.run('Bearer mobile','status'));
  role='assistant';
  await assert.rejects(run('start'));
  role='owner';
  const state=await start();
  assert.equal(service.callback('wrong','code'),'invalid');
  const ticket=service.callback(state,null,'access_denied');
  assert.equal((await service.run('Cookie second','finish',ticket)).status,'invalid');
  assert.equal((await run('finish',ticket)).status,'cancelled');
  assert.equal((await run('finish',ticket)).status,'invalid');
  const expired=await start();
  service.flow.until=0;
  assert.equal(service.callback(expired,'code'),'invalid');
  const connect=async()=>{
    const html=controller.callback({state:await start(),code:'never-echo-this'});
    assert.ok(!html.includes('never-echo-this'));
    return run('finish',html.match(/#google=([\w-]+)/)[1]);
  };
  const permissions = scopes.replace('coursework.students','student-submissions.students');
  assert.equal(await service.google.teacher('fake',permissions),'verified');
  assert.equal(await service.google.teacher('fake',scopes.replace('coursework.students','coursework.me')),'missingWork');
  assert.equal(await service.google.teacher('fake',scopes.replace('topics.readonly','topics')),'missingTopics');
  wrong=true;
  assert.equal((await connect()).status,'denied');
  assert.equal((await run('status')).status,'offline');
  wrong=false;
  assert.deepEqual(await connect(),{status:'connected',email:'teacher@example.org'});
  assert.ok(!(await readFile(path)).includes('private-refresh'));
  service.access=undefined;
  assert.equal((await run('status')).status,'connected');
  assert.equal(refresh,1);
  revoked=true;
  service.access=undefined;
  assert.equal((await run('status')).status,'offline');
  revoked=false;
  assert.equal((await connect()).status,'connected');
  fail=true;
  await assert.rejects(run('disconnect'));
  assert.ok(await service.store.read());
  fail=false;
  assert.equal((await run('disconnect')).status,'offline');
  assert.equal(await service.store.read(),undefined);
});

import { teacherCourses } from '../dist/modules/classroom/courses.js';
import { ClassesService } from '../dist/modules/classes/classes.service.js';

test('Classroom recorre páginas cortas, filtra datos y rechaza resultados parciales', async t=>{
  const row={id:'1',name:'Diseño',courseState:'ACTIVE',section:'A'};
  let mode='normal';
  t.mock.method(globalThis,'fetch',async url=>{
    const params=new URL(url).searchParams;
    assert.equal(params.get('teacherId'),'me');
    assert.ok(params.getAll('courseStates').includes('ARCHIVED'));
    if(!params.has('pageToken')) return Response.json({courses:[{...row,enrollmentCode:'ignored'}],nextPageToken:'next'});
    if(mode==='repeat') return Response.json({nextPageToken:'next'});
    if(mode==='denied') return new Response(null,{status:403});
    return Response.json({courses:[{...row,id:'2',courseState:'ARCHIVED'}]});
  });
  assert.deepEqual(await teacherCourses('fake'),[row,{...row,id:'2',courseState:'ARCHIVED'}]);
  mode='repeat';
  await assert.rejects(teacherCourses('fake'));
  mode='denied';
  await assert.rejects(teacherCourses('fake'),{status:403});
});

test('Vínculo por clase, permisos, revisión y conflictos de Classroom',async()=>{
  const query=value=>({session:async()=>value});
  let role='assistant', reserved=[], calls=0;
  const row={_id:'class',revision:1,courseIds:['a','b'],subjectId:'subject'};
  const db={transaction:fn=>fn({}),models:{
    auditEvents:class {async save(){}},
    institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    periods:{find:()=>query([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1})))},
    subjects:{exists:()=>query(true)},courses:{countDocuments:()=>query(2)},
    classes:{findOne:()=>query({...row}),distinct:()=>query(reserved),
      updateOne:async(filter,change)=>{
        assert.equal(filter.revision,row.revision);
        row.revision++;
        row.classroomCourseId=change.$set?.classroomCourseId;
        return {matchedCount:1};
      }}
  }};
  const service=new ClassesService(db,{authenticate:async()=>({user:{_id:'owner',session:{channel:'web'}},scope:{systemRole:role}})},
    {courses:async()=>{calls++;return {status:'ready',courses:[{id:'1',courseState:'ACTIVE'},{id:'2',courseState:'ARCHIVED'}]}}});
  const run=input=>service.classroom('Cookie test',{id:'school',year:'2026',classId:'class'},input);
  await assert.rejects(run(),{status:403});
  assert.equal(calls,0);
  role='owner';
  await assert.rejects(run({revision:1,courseId:'2'}),{status:409});
  await assert.rejects(run({revision:1,courseId:'missing'}),{status:409});
  reserved=['1'];
  await assert.rejects(run({revision:1,courseId:'1'}),{status:409});
  reserved=[];
  assert.equal((await run({revision:1,courseId:'1'})).linkedId,'1');
  assert.equal((await run()).linkedId,'1');
  await assert.rejects(run({revision:1,courseId:''}),{status:409});
  const before=calls;
  assert.equal((await run({revision:2,courseId:''})).linkedId,'');
  assert.equal(calls,before);
});

import { classroomStudents, compareRoster, checkPairs } from '../dist/modules/classroom/students.js';

test('M09.05 · páginas de estudiantes, permisos y respuesta incompleta',async t=>{
  let denied=false;
  const student=userId=>({userId,profile:{name:{fullName:'Apellido '+userId},emailAddress:'ignored'}});
  t.mock.method(globalThis,'fetch',async url=>{
    const q=new URL(url);
    assert.equal(q.pathname,'/v1/courses/example/students');
    if (!q.searchParams.get('pageToken')) return Response.json({students:[student('a')],nextPageToken:'next'});
    if (denied) return new Response(null,{status:403});
    return Response.json({students:[student('b')]});
  });
  assert.deepEqual(await classroomStudents('fake','example'),[{userId:'a',name:'Apellido a'},{userId:'b',name:'Apellido b'}]);
  denied=true;
  await assert.rejects(classroomStudents('fake','example'),{status:403});
});

test('M09.05 · paralelos, apellido único, homónimos, traslado, reutilización y duplicados',()=>{
  const local=['Luna María','Pérez Soto Luis','Pérez Soto Luis','Peña Elena','Cruz Pedro','Sol Ada'].map((displayName,i)=>({
    displayName,studentCode:'EST-'+i,courseId:i?'b':'a',prefix:i?'3B SM':'3A SM',
    classroomUserId:i===4?'4':undefined
  }));
  const remote=['3A SM Maria Luna','3B SM Luis Pérez Soto','3B SM Elena Pena','3A SM Ada Sol','Nombre anterior','Trasladado']
    .map((name,i)=>({name,userId:String(i)}));
  const view=compareRoster(remote,local,new Set(['4','5']));
  assert.deepEqual(view.students.map(s=>s.status),['suggested','ambiguous','pending','pending','linked','blocked']);
  assert.equal(view.students[4].studentCode,'EST-4');
  const pair={userId:'0',studentCode:'EST-0'};
  checkPairs(view,[pair]);
  for(const p of [{...pair,userId:'5'},{...pair,userId:'4'},{...pair,studentCode:'EST-4'},
    {...pair,userId:'unknown'},{...pair,studentCode:'EST-99'}]) assert.throws(()=>checkPairs(view,[p]));
  assert.throws(()=>checkPairs(view,[pair,{...pair,userId:'1'}]));
  assert.throws(()=>checkPairs(view,[pair,{...pair,studentCode:'EST-1'}]));
  const duplicate=compareRoster([...remote,{userId:'6',name:'Luna María'}],local,new Set());
  assert.equal(duplicate.students[0].status,'ambiguous');
});

test('M09.05 · guardar, reutilizar y excluir una inscripción retirada en la misma clase',async()=>{
  let assigned,revision=1,enrolled=true,role='owner',writes=0;
  const row=()=>({_id:'class',revision,courseIds:['a','b'],subjectId:'subject',classroomCourseId:'google'});
  const q=value=>({select(){return this},session:async()=>value,then(resolve){resolve(value)}});
  const collection=values=>({find:()=>q(values)});
  const student=()=>({_id:'person',studentCode:'EST-1',profile:{displayName:'Luna Ana'},classroomUserId:assigned});
  const enrollment={_id:'enrollment',studentMembershipId:'member'};
  const models={
    auditEvents:class {async save(){}},
    institutions:{findOne:()=>q({settings:{activeAcademicYear:2026}})},
    periods:collection([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1}))),
    classes:{findOne:()=>q(row()),updateOne:async()=>{revision++;return {matchedCount:1}}},
    courses:{...collection([{_id:'a',grade:3,level:'secondary',section:'A',shift:'morning'}]),findOne:()=>q({active:true})},
    subjects:collection([{_id:'subject',active:true}]),
    memberships:{...collection([{_id:'member',userId:'person'}]),updateMany:async()=>({matchedCount:1})},
    enrollments:{find:filter=>q(filter.courseId==='a'?[enrollment]:[]),distinct:()=>q(['member'])},
    classEnrollments:{find:()=>q(enrolled?[{...enrollment,enrollmentId:'enrollment',classId:'class'}]:[])},
    users:{collection:{createIndex:async()=>{}},find:filter=>q(filter.studentCode?.$in?.length===0?[]:[student()]),
      distinct:()=>q(assigned?[assigned]:[]),bulkWrite:async ops=>{
        assert.equal(ops[0].updateOne.filter.studentCode,'EST-1');
        assigned=ops[0].updateOne.update.$set.classroomUserId;writes++;return {matchedCount:1};
      }}
  };
  const service=new ClassesService({models,transaction:fn=>fn({})},
    {authenticate:async()=>({user:{_id:'owner',session:{channel:'web'}},scope:{systemRole:role}})},
    {students:async()=>[{userId:'g1',name:'3A SM Ana Luna'}]});
  const run=input=>service.matches('Cookie auth',{id:'school',year:'2026',classId:'class'},input);
  const batch={confirmed:true,revision:1,pairs:[{userId:'g1',studentCode:'EST-1'}]};
  role='assistant';await assert.rejects(run(),{status:403});role='owner';
  assert.equal((await run()).students[0].status,'suggested');
  assert.equal(writes,0);
  enrolled=false;await assert.rejects(run(batch),{status:409});enrolled=true;
  assert.equal((await run(batch)).students[0].status,'linked');
  assert.equal((await run()).students[0].status,'linked');
  await assert.rejects(run(batch),{status:409});
  enrolled=false;
  assert.equal((await run()).students[0].status,'blocked');
  assert.equal(writes,1);
});

import {loadWork} from '../dist/modules/classroom/work.js';
import {trimester,workPreview,prepareWork} from '../dist/modules/classes/work.js';

test('M09.06 · temas y trabajos publicados con paginación y rechazo de lectura parcial',async t=>{
  let fail=false;
  t.mock.method(globalThis,'fetch',async url=>{
    const {pathname,searchParams}=new URL(url);
    const id=searchParams.get('pageToken') || 'first';
    const more=id==='first'?{nextPageToken:'next'}:{};
    if (pathname.endsWith('/topics')) {
      assert.match(searchParams.get('fields'),/topic\(/);
      return Response.json({...more,topic:[{topicId:id,name:'Tema '+id}]});
    }
    assert.equal(searchParams.get('courseWorkStates'),'PUBLISHED');
    if (fail && !more.nextPageToken) return new Response(null,{status:403});
    return Response.json({...more,courseWork:[{id,title:'Work '+id,state:'PUBLISHED'}]});
  });
  const result=await loadWork('test','demo');
  assert.equal(result.topics.length,2);
  assert.equal(result.works.length,2);
  fail=true;await assert.rejects(loadWork('test','demo'),{status:403});
});

test('M09.06 · trimestre por tema, códigos, escalas y destinatarios individuales',()=>{
  assert.deepEqual(['1er Trimestre','2do Trimestre','3er Trimestre','Trimestre II','1.º trimestre','Primer trimestre','1 y 2 trimestre','Otro'].map(trimester),[1,2,3,2,1,1,0,0]);
  const terms=[1,2,3].map(i=>({id:'period'+i,practice:'p'+i,exam:'e'+i}));
  const base={title:'Ejemplo',topicId:'topic',maxPoints:40,state:'PUBLISHED',assigneeMode:'ALL_STUDENTS',dueDate:{day:3,month:12,year:2026}};
  const source={topics:[{name:'Primer trimestre',topicId:'topic'}],works:[
    {id:'a',...base},{id:'b',...base,maxPoints:45},{id:'c',...base,assigneeMode:'INDIVIDUAL_STUDENTS',individualStudentsOptions:{studentIds:['private-id']}},
    {id:'d',...base,maxPoints:undefined},{id:'e',...base,maxPoints:100},{id:'f',...base,topicId:null}]};
  const preview=(saved=[])=>workPreview('example',source,{practice:40,exam:45},terms,saved);
  const view=preview();
  assert.equal(view.rows[0].ordinal,1);
  assert.equal(view.rows[2].recipients,1);
  assert.ok(!JSON.stringify(view).includes('private-id'));
  const item={id:'a',number:1,category:'practice',reviewedRecipients:false};
  const save=(items,view=preview(),ordinal=1)=>prepareWork('example',view,terms,{ordinal,confirmed:true,items});
  const entries=save([item,{...item,id:'b',category:'exam'}]);
  assert.deepEqual(entries.map(e=>e.code),['TP01','EX01']);
  for (const patch of [{id:'c'},{id:'d'},{id:'e'},{id:'f'},{id:'missing'},{category:'exam'},{number:0},{number:1.5}])
    assert.throws(()=>save([{...item,...patch}]),{status:409});
  assert.throws(()=>save([item],view,2),{status:409});
  assert.throws(()=>save([item,{...item,id:'c',reviewedRecipients:true}]),{status:409});
  assert.equal(save([{...item,id:'c',reviewedRecipients:true}]).length,1);
  source.works[0].title='Nuevo título';
  assert.equal(preview(entries).rows[0].code,'TP01');
  assert.throws(()=>save([item],preview(entries)),{status:409});
  assert.throws(()=>save([item],preview([{...entries[0],code:'TP1',externalId:'another'}])),{status:409});
  source.topics.push({topicId:'other',name:'Trimestre 1'});
  assert.throws(()=>save([item]),{status:409});
});

import {loadSubmissions} from '../dist/modules/classroom/submissions.js';
import {difference,compareSubmissions} from '../dist/modules/classes/submissions.js';

const work07={id:'work',title:'Ejemplo',maxPoints:40,assigneeMode:'ALL_STUDENTS'};
const people07=[{studentCode:'EST-1',displayName:'Ejemplo',parallel:'A',listNumber:1,googleId:'u'}];
const submission07={id:'s',userId:'u',courseWorkId:'work',history:[],state:'TURNED_IN',attached:false,late:false};
const evaluate07=patch=>compareSubmissions(work07,[{...submission07,...patch}],people07).rows[0];

test('M09.07 · puntos directos, ausencia, cero y borrador privado',()=>{
  for(const assignedGrade of [1,18.25,40]) assert.equal(evaluate07({assignedGrade}).score,assignedGrade);
  for(const assignedGrade of [-1,0.5,40.01,NaN]) {
    const result=evaluate07({assignedGrade});
    assert.equal(result.status,'review');
    assert.equal(result.score,undefined);
  }
  assert.equal(evaluate07({assignedGrade:0}).observed,0);
  assert.equal(evaluate07({assignedGrade:0}).score,1);
  assert.equal(evaluate07({assignedGrade:0,state:'CREATED'}).basis,'zero');
  const draft=evaluate07({draftGrade:35});
  assert.equal(draft.status,'pendingGrade');
  assert.equal(draft.score,undefined);
  assert.ok(!JSON.stringify(draft).includes('35'));
  const pending=evaluate07({attached:true,state:'CREATED',late:true});
  assert.equal(pending.status,'pendingDelivery');
  assert.equal(pending.score,1);
  assert.equal(pending.attached,true);
  assert.equal(pending.late,true);
  assert.equal(evaluate07({state:'RETURNED'}).status,'pendingGrade');
  assert.equal(evaluate07({state:'RECLAIMED_BY_STUDENT',assignedGrade:25}).status,'review');
});

test('M09.07 · historial de anulación, reenvío, devolución y nota anterior',()=>{
  const events=(...states)=>states.map((state,i)=>({state,stateTimestamp:new Date(1000*i).toISOString()})).reverse();
  const history=events('CREATED','TURNED_IN','RECLAIMED_BY_STUDENT','TURNED_IN','RETURNED');
  const row=evaluate07({state:'RETURNED',history,assignedGrade:39});
  assert.equal(row.deliveries,2);
  assert.ok(row.reclaimed && row.resubmitted && row.returned);
  assert.equal(row.score,39);
  assert.equal(evaluate07({state:'TURNED_IN',history}).status,'review');
  assert.equal(evaluate07({state:'TURNED_IN',history:events('TURNED_IN','RETURNED','TURNED_IN'),assignedGrade:29}).status,'review');
});

test('M09.07 · asignación, vínculos, duplicados y separación por actividad',()=>{
  const individual={...work07,assigneeMode:'INDIVIDUAL_STUDENTS',individualStudentsOptions:{studentIds:['other']}};
  assert.equal(compareSubmissions(individual,[],people07).rows[0].status,'unassigned');
  assert.equal(compareSubmissions(individual,[submission07],people07).rows[0].status,'review');
  assert.equal(compareSubmissions(work07,[],people07).rows[0].status,'review');
  const unmatched=compareSubmissions(work07,[{...submission07,assignedGrade:32}],[{...people07[0],googleId:undefined}]);
  assert.equal(unmatched.unmatched,1);
  assert.equal(unmatched.rows[0].score,undefined);
  assert.equal(compareSubmissions(work07,[submission07,{...submission07,id:'another'}],people07).rows[0].status,'review');
  assert.throws(()=>compareSubmissions(work07,[{...submission07,courseWorkId:'other'}],people07));
  assert.throws(()=>compareSubmissions(work07,[],[...people07,...people07]));
});

test('M09.07 · paginación completa sin datos de adjuntos, borradores o actores',async t=>{
  let fail=false;
  t.mock.method(globalThis,'fetch',async url=>{
    const q=new URL(url);
    assert.equal(q.pathname,'/v1/courses/class/courseWork/work/studentSubmissions');
    assert.ok(!q.searchParams.get('fields').includes('draftGrade'));
    if(q.searchParams.get('pageToken')) return fail ? new Response(null,{status:403}) :
      Response.json({studentSubmissions:[{...submission07,id:'other',userId:'second'}]});
    return Response.json({studentSubmissions:[{...submission07,draftGrade:37,
      submissionHistory:[{stateHistory:{state:'TURNED_IN',stateTimestamp:'2026-01-01T00:00:00Z',actorUserId:'private'}}],
      assignmentSubmission:{attachments:[{link:{url:'private'}}]}}],nextPageToken:'next'});
  });
  const rows=await loadSubmissions('fake','class','work');
  assert.equal(rows.length,2);
  assert.equal(rows[0].attached,true);
  assert.ok(!JSON.stringify(rows).includes('private'));
  assert.ok(!('draftGrade' in rows[0]));
  fail=true;await assert.rejects(loadSubmissions('fake','class','work'),{status:403});
});

test('preview compares only original points and protects exceptions',()=>{
  const prior={assignmentStatus:'assigned',original:{score:22}};
  const row={status:'graded',score:31,issue:''};
  assert.equal(difference(row).action,'create');
  assert.equal(difference(row,prior).action,'change');
  assert.equal(difference({...row,score:22},prior).action,'same');
  assert.equal(difference(row,{assignmentStatus:'assigned'}).action,'change');
  for(const extra of [{published:{}},{draft:{source:'manual'}},{hasDiscrepancy:true},{assignmentStatus:'unassigned'}])
    assert.equal(difference(row,{...prior,...extra}).action,'conflict');
  assert.equal(difference({status:'pendingGrade'},prior).action,'conflict');
  assert.equal(difference({status:'unassigned'}).action,'excluded');
  assert.equal(difference({status:'review',issue:'Nota fuera de escala'}).reason,'Nota fuera de escala');
});

import {updateOriginal} from '../dist/modules/classes/import-grades.js';

test('pending grade fills the same cell and identical reads preserve approval',()=>{
  const grade={_id:'cell',assignmentStatus:'assigned'};
  const first=updateOriginal(grade,30,'one',new Date());
  assert.equal(first.gradeId,'cell');
  assert.equal(grade.draft.revision,1);
  grade.draft.status='approved';
  grade.approvedReviewItemId='approval';
  assert.equal(updateOriginal(grade,30,'two',new Date()),undefined);
  assert.equal(grade.draft.status,'approved');
  const second=updateOriginal(grade,36,'three',new Date());
  assert.equal(second.revision,2);
  assert.equal(first.score,30);
  assert.equal(grade.draft.score,36);
  assert.equal(grade.draft.status,'pending');
  assert.equal(grade.approvedReviewItemId,undefined);
});

test('fresh originals preserve manual, published and in-flight values',()=>{
  for(const extra of [{published:{score:20}},{draft:{source:'manual',score:31}},{draft:{source:'classroom',status:'syncing',score:24}}]){
    const grade={original:{score:24},revision:2,...structuredClone(extra)};
    assert.equal(updateOriginal(grade,33,'new',new Date()),undefined);
    assert.equal(grade.original.score,33);
    assert.equal(grade.revision,2);
    assert.equal(grade.hasDiscrepancy,true);
    for(const key of Object.keys(extra)) assert.deepEqual(grade[key],extra[key]);
  }
});

function auditFixture10(){
  const events=[];
  const db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  const auth={authenticate:async()=>({user:{_id:'owner',session:{channel:'web'}},scope:{systemRole:'owner'}})};
  return {events,db,auth};
}

test('M09.10 · OAuth audit only records known actions and outcomes',async()=>{
  const {events,db,auth}=auditFixture10();
  const service=new ClassroomService(auth,db);
  const controller=new ClassroomController(service);
  const call=action=>controller.run('Cookie private',{action,ticket:'private-ticket'});
  service.run=async()=>({status:'connected',email:'private@example.test'});
  service.courses=async()=>({status:'denied',courses:[]});
  await call('finish');
  await call('courses');
  await assert.rejects(call('private-action'),{status:403});
  service.run=async()=>{throw new Error('private-response');};
  await assert.rejects(call('disconnect'));
  assert.deepEqual(events.map(e=>[e.action,e.status]),[['classroom.finish','success'],['classroom.courses','denied'],
    ['classroom.invalid','denied'],['classroom.disconnect','failed']]);
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('M09.10 · refresh once after 401, discard partial pages, deny revoked access and allow a later retry',async t=>{
  const {auth,db}=auditFixture10();
  const service=new ClassroomService(auth,db);
  service.access={token:'expired',until:Date.now()+60000};
  service.store={read:async()=>'refresh'};
  let refreshes=0,mode=401;
  service.google={tokens:async()=>({access_token:'fresh'+(++refreshes),expires_in:3600})};
  const request=()=>service.submissions('Cookie owner','course','work');
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(!new URL(url).searchParams.has('pageToken')) return Response.json({studentSubmissions:[
      {courseWorkId:'work',userId:'user',state:'TURNED_IN',id:'first'}],nextPageToken:'continue'});
    if(options.headers.Authorization==='Bearer expired'||mode!==200) return new Response('private response',{status:mode});
    return Response.json({studentSubmissions:[{courseWorkId:'work',userId:'user2',state:'RETURNED',id:'second'}]});
  });
  await assert.rejects(request(),{status:409});
  assert.equal(refreshes,1);
  for(const status of [403,404,429,503]){
    mode=status;
    await assert.rejects(request(),err=>err.status===(status<429?409:503)&&!JSON.stringify(err).includes('private'));
  }
  mode=200;
  assert.deepEqual((await request()).map(r=>r.id),['first','second']);
  assert.equal(refreshes,2);
});

test('M09.10 · class scope, permission loss during Google reads and failure audit',async()=>{
  const {auth,events,db}=auditFixture10();
  const path={id:'school',classId:'class',year:'2026'};
  const allowed=q=>q._id===path.classId && q.institutionId===path.id && q.academicYear===2026;
  db.models.classes={findOne:q=>({select:async()=>allowed(q)?{classroomCourseId:'private-course'}:null}),exists:async q=>allowed(q)};
  let calls=0;
  const google={work:async()=>{calls++;throw new Error('private response');}};
  const service=new ClassesService(db,auth,google);
  for(const change of [{id:'other'},{year:'2025'},{classId:'other'}]){
    await assert.rejects(service.work('Cookie private',{...path,...change}),{status:404});
    await assert.rejects(service.importHistory('Cookie private',{...path,...change}),{status:404});
  }
  assert.equal(calls,0);
  await assert.rejects(service.work('Cookie private',path));
  assert.equal(events.at(-1).status,'failed');
  google.work=async()=>{
    auth.authenticate=async()=>({user:{_id:'owner',session:{channel:'web'}},scope:{systemRole:'assistant'}});
    return {topics:[],works:[]};
  };
  await assert.rejects(service.work('Cookie private',path),{status:403});
  assert.equal(events.at(-1).status,'denied');
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('M10 · preserve the source of a one and release a pending draft when delivered',()=>{
  const grade={assignmentStatus:'assigned'};
  const pending=evaluate07({state:'CREATED'});
  const entry=updateOriginal(grade,pending.score,'first',new Date(),pending.basis);
  assert.equal(entry.result,'notSubmitted');
  assert.equal(grade.original.basis,'pendingDelivery');
  assert.equal(difference(pending,grade).action,'same');
  assert.equal(difference(evaluate07({}),grade).action,'change');
  assert.equal(difference(evaluate07({}),{...grade,draft:{source:'manual'}}).action,'conflict');
  const zero=updateOriginal(grade,1,'second',new Date(),'zero');
  assert.equal(zero.result,'notSubmitted');
  assert.equal(grade.original.basis,'zero');
  assert.equal(updateOriginal(grade,1,'third',new Date()).result,'graded');
  assert.equal(updateOriginal(grade,2,'fourth',new Date()).result,'graded');
});

import {activityChange} from '../dist/modules/classes/manage-activity.js';

test('M10.03 · renumber, correct scale, archive, free the code and restore',()=>{
  const a={externalId:'classroom:course:a',active:true,code:'EX01',maxScore:45};
  const input={operation:'edit',confirmed:true,category:'practice',number:2};
  const categories=[{code:'practice',categoryId:'p',active:true,maxPoints:40}];
  const apply=(patch={},taken=[],history=true,highest=40)=>activityChange(a,{...input,...patch},categories,taken,history,highest);
  const change=apply();
  assert.equal(change.code,'TP02');
  assert.equal(change.maxScore,40);
  assert.equal(change.sourceMax,45);
  assert.throws(()=>apply({},['TP2']),{reason:'duplicateCode'});
  assert.throws(()=>apply({},[],true,41),{reason:'aboveMaximum'});
  assert.throws(()=>apply({confirmed:false}),{status:409});
  assert.equal(apply({operation:'remove'}).operation,'archive');
  assert.equal(apply({operation:'remove'},[],false).operation,'delete');
  const archived={...a,active:false,archivedExternalId:a.externalId,externalId:undefined};
  assert.throws(()=>activityChange(archived,input,categories,[],true,40),{status:409});
  assert.equal(activityChange(archived,{...input,operation:'restore'},categories,[],true,40).link,a.externalId);
  const source={topics:[{topicId:'topic',name:'1er trimestre'}],works:[{...work07,id:'a',topicId:'topic',maxPoints:45}]};
  const preview=saved=>workPreview('course',source,{practice:40,exam:45},[{id:'term',practice:'p',exam:'e'}],[{...saved,periodId:'term'}]);
  assert.equal(preview(archived).taken[0].length,0);
  assert.match(preview(archived).rows[0].issue,/Archivada/);
  assert.equal(preview({...a,...change}).rows[0].issue,'');
  assert.equal(preview({...a,...change}).rows[0].max,40);
  const raw=[{...submission07,assignedGrade:44}];
  assert.equal(compareSubmissions({...work07,maxPoints:45},raw,people07,40).rows[0].status,'review');
  assert.equal(compareSubmissions(work07,[{...submission07,assignedGrade:39}],people07,45).rows[0].score,39);
});

import {applyExclusions} from '../dist/modules/classes/exclusions.js';
import {compareOriginals} from '../dist/modules/classes/submissions.js';
import {savedCell as saved104} from '../dist/modules/classes/gradebook.js';
import {categoryControl as mean104} from '../dist/modules/grades/evaluation-rules.js';

test('M10.04 · local exceptions apply to eligible seats, not names, and survive imports',()=>{
  const apply=(exclude,restore)=>applyExclusions(['old','a'],new Set(['a','b','c']),{confirmed:true,exclude,restore});
  assert.deepEqual(apply(['b','c'],['a']),['old','b','c']);
  for(const args of [[[],[]],[['outside'],[]],[['a'],[]],[['b'],['b']],[[],['b']],[['b','b'],[]]])
    assert.throws(()=>apply(...args),{status:409});
  const grade={assignmentStatus:'assigned',classEnrollmentId:'a',original:{score:35},draft:{score:36},published:{score:30}};
  const seats=new Map([[people07[0].studentCode,'a']]);
  const submissions=[{...submission07,state:'CREATED'}];
  const normal=compareSubmissions(work07,submissions,people07);
  const view=excluded=>compareOriginals(normal,seats,submissions,people07,[grade],excluded);
  const local=view(['a']);
  assert.equal(local.rows[0].action,'excluded');
  assert.equal(local.rows[0].score,undefined);
  assert.notEqual(local.snapshot,view([]).snapshot);
  const cell=saved104(grade,undefined,true);
  assert.equal(cell.status,'unassigned');
  assert.equal(cell.published,30);
  assert.equal(mean104([{assessmentId:'a',...cell},{assessmentId:'b',status:'graded',score:28}],40).average,28);
  assert.equal(saved104(grade,undefined,false).draft,36);
});

test('M10.04 · individual audience is explicit, unknown recipients and absent submissions never incur a one',()=>{
  const individual={...work07,assigneeMode:'INDIVIDUAL_STUDENTS'};
  const read=studentIds=>compareSubmissions({...individual,individualStudentsOptions:{studentIds}},[],people07);
  for(const ids of [[],['u','u'],[''],[null],'u']) assert.throws(()=>read(ids),{status:409});
  const result=read(['u','other']);
  assert.equal(result.unmatched,1);
  assert.equal(result.rows[0].status,'review');
  assert.equal(result.rows[0].score,undefined);
  assert.equal(read(['other']).rows[0].status,'unassigned');
});
