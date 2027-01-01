import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/main.js';
import { ClassesService } from '../dist/modules/classes/classes.service.js';
import { readRoster } from '../dist/modules/classes/roster.js';

test('mixed roster prioritizes single surnames and numbers both groups consecutively',async()=>{
  const query=data=>({select(){return this},session:async()=>data});
  const collection=data=>({find:()=>query(data)});
  const users=['Bravo','Zeta','Ávila','Ávila','Vega','Alba'].map((displayName,i)=>({
    _id:i,studentCode:'EST-'+[1,2,4,3,5,6][i],
    profile:i===0 ? {displayName} : {displayName,hasSingleSurname:i!==5},
  }));
  const models={
    institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    periods:collection([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1}))),
    classes:{findOne:()=>query({_id:'class',subjectId:'subject'})},
    courses:{findOne:()=>query({active:true})},subjects:collection([{_id:'subject',active:true}]),
    classEnrollments:collection([]),users:collection(users),
    memberships:collection(users.map(({_id})=>({_id,userId:_id}))),
    enrollments:collection(users.map(({_id})=>({_id,studentMembershipId:_id,listNumber:[1,9][_id]}))),
  };
  const {students}=await readRoster(models,{},{
    id:'school',year:2026,classId:'class',courseId:'course'
  },{id:'owner',assistant:false});
  assert.deepEqual(students.map(s=>s.studentCode),['EST-3','EST-4','EST-5','EST-2','EST-6','EST-1']);
  assert.deepEqual(students.map(s=>s.listNumber),[1,2,3,4,5,6]);
  assert.deepEqual(students[3],{revision:0,enrollmentId:'1',displayName:'Zeta',studentCode:'EST-2',listNumber:4,status:'unassigned'});
  models.memberships.findOne=()=>query({_id:'assistant'});
  models.classEnrollments=collection([{enrollmentId:1,studentMembershipId:1,classId:'class'}]);
  const restricted=await readRoster(models,{},{
    id:'school',year:2026,classId:'class',courseId:'course'
  },{id:'assistant',assistant:true});
  assert.ok(!('enrollmentId' in restricted.students[0]));
  assert.deepEqual(restricted.students.map(s=>[s.studentCode,s.listNumber]),[['EST-2',4]]);
});

test('classes enforce web ownership, annual limits and unique courses',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const id='1'.repeat(24), subject='2'.repeat(24);
  const url=await app.getUrl();
  const root=url+'/api/v1/institutions/'+id+'/years/2026/classes';
  const send=(method='GET',suffix='',body,headers={})=>fetch(root+suffix,{
    method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),
  });
  assert.equal((await send('GET','/by-subject/bad')).status,400);
  assert.equal((await send('GET','/by-subject/'+subject)).status,401);
  assert.equal((await send('GET','/by-teacher/bad')).status,400);
  assert.equal((await send('GET','/by-teacher/'+id)).status,401);
  assert.equal((await send('GET','/by-course/bad')).status,400);
  assert.equal((await send('GET','/by-course/'+id)).status,401);
  const roster='/'+id+'/courses/'+subject+'/roster';
  const route=roster.replace('/roster','/registrations');
  const groupRoute=roster.replace('/roster','/group-registration');
  const change={action:'enroll',confirmed:true,revision:0,enrollmentId:subject};
  const entry={enrollmentId:subject,revision:0};
  const group={students:[entry,{...entry,enrollmentId:id}],confirmed:true};
  assert.equal((await send('POST',groupRoute,group)).status,401);
  for (const patch of [{students:[]},{students:[entry,entry]},{students:[null]},{students:[change]},
    {students:[{...entry,revision:-1}]},{confirmed:false},{action:'withdraw'}])
    assert.equal((await send('POST',groupRoute,{...group,...patch})).status,400);
  assert.equal((await send('POST',route,change)).status,401);
  for (const patch of [{action:'switch'},{revision:-1},{confirmed:false},{enrollmentId:'bad'},{specialtyBlockCode:'x'}])
    assert.equal((await send('POST',route,{...change,...patch})).status,400);
  assert.equal((await send('GET',roster)).status,401);
  assert.equal((await send('GET','/bad/courses/'+subject+'/roster')).status,400);
  const input={teacherId:id,subjectId:subject,courseIds:[id],terms:Array(3).fill({practice:40,exam:45})};
  const {terms,...assignment}=input;
  assert.equal((await send()).status,401);
  assert.equal((await send('POST','',assignment)).status,401);
  assert.equal((await send('POST','',input)).status,400);
  assert.equal((await send('GET','/annual-limits')).status,401);
  assert.equal((await send('POST','/annual-limits',{practice:40,exam:45,confirmed:false,revision:0})).status,400);
  for(const change of [{courseIds:[]},{courseIds:[id,id]},{grants:[]},{terms:[]},
    {terms:[...input.terms,{exam:40,practice:40}]},{terms:[...input.terms.slice(1),{practice:0,exam:1}]},
    {terms:[...input.terms.slice(1),{practice:40,exam:45,averageVisible:true}]}])
    assert.equal((await send('POST','',{...input,...change})).status,400);
  const book='/'+id+'/gradebook/';
  assert.equal((await send('GET',book+'1')).status,401);
  assert.equal((await send('GET',book+'4')).status,400);
  assert.equal((await send('GET',book+'1/audit')).status,401);
  assert.equal((await send('GET',book+'4/audit')).status,400);
  const drafts=book+'1/drafts';
  const draft={revision:1,confirmed:true,copyConfirmed:false,reason:'Control',changes:[{assessmentId:id,seatId:id,value:'32,5'}]};
  assert.equal((await send('POST',drafts,draft)).status,401);
  for(const invalid of [{reason:' '},{confirmed:false},{changes:[]},{changes:[{...draft.changes[0],value:'-5'}]}])
    assert.equal((await send('POST',drafts,{...draft,...invalid})).status,400);
  const exclusions=book+'1/exclusions';
  const changes={assessmentId:id,revision:1,confirmed:true,exclude:[id],restore:[]};
  assert.equal((await send('POST',exclusions,changes)).status,401);
  for(const patch of [{confirmed:false},{exclude:[id,id]},{restore:['wrong']},{revision:0}])
    assert.equal((await send('POST',exclusions,{...changes,...patch})).status,400);
  const activity=book+'1/activity';
  const edit={operation:'edit',category:'practice',number:2,assessmentId:id,revision:1,confirmed:true};
  assert.equal((await send('POST',activity,edit)).status,401);
  for(const patch of [{operation:'delete'},{confirmed:false},{number:0},{category:'other'},{number:1.1}])
    assert.equal((await send('POST',activity,{...edit,...patch})).status,400);
  const imports='/'+id+'/classroom/imports';
  const batch={version:'a'.repeat(64),requestId:'b'.repeat(36),ordinal:1,confirmed:true,
    items:[{id:'work',category:'practice',number:1,reviewedRecipients:false,snapshot:'c'.repeat(64)}]};
  assert.equal((await send('GET',imports)).status,401);
  assert.equal((await send('POST',imports,batch)).status,401);
  assert.equal((await send('POST',imports,{...batch,confirmed:false})).status,400);
  assert.equal((await send('POST',imports,{...batch,items:[{...batch.items[0],score:39}]})).status,400);
  const submissions='/'+id+'/classroom/submissions';
  const query={workId:'test',ordinal:1,version:'a'.repeat(64)};
  assert.equal((await send('POST',submissions,query)).status,401);
  assert.equal((await send('POST',submissions,{...query,ordinal:4})).status,400);
  const recipients=book+'1/notice-recipients';
  assert.equal((await send('GET',recipients+'?kind=grades')).status,401);
  for(const q of ['','?kind=unknown','?kind=grades&activityId=bad','?kind=grades&courseId=bad','?kind=grades&userId='+id])
    assert.equal((await send('GET',recipients+q)).status,400);
  const notice={kind:'grades',userIds:[id],includePush:false};
  const confirm={...notice,confirmed:true,requestId:'a'.repeat(32),stamp:'b'.repeat(64)};
  const previewUrl=book+'1/notice-preview',confirmUrl=book+'1/notice-confirm';
  assert.equal((await send('POST',previewUrl,notice)).status,401);
  assert.equal((await send('POST',confirmUrl,confirm)).status,401);
  for(const patch of [{userIds:[]},{userIds:[id,id]},{kind:'announcement'},{includePush:'true'},{score:35},{confirmed:true}])
    assert.equal((await send('POST',previewUrl,{...notice,...patch})).status,400);
  for(const patch of [{stamp:'x'},{requestId:''},{confirmed:false},{gradeVersions:[]}])
    assert.equal((await send('POST',confirmUrl,{...confirm,...patch})).status,400);
  const syncBody={confirmed:true,password:'test-password',keys:['f'.repeat(64)]};
  assert.equal((await send('POST',book+'1/sync',syncBody)).status,401);
  for(const patch of [{password:''},{keys:[]},{confirmed:false},{keys:[...syncBody.keys,...syncBody.keys]},{score:39},{cell:'G6'}])
    assert.equal((await send('POST',book+'1/sync',{...syncBody,...patch})).status,400);
  const service=app.get(ClassesService);
  const events=[];
  service.db={models:{auditEvents:class {
    constructor(event){this.event=event;}
    async save(){events.push(this.event);}
  }}};
  for (const [channel,systemRole] of [['web','assistant'],['mobile',undefined],['mobile','owner']]) {
    service.auth={authenticate:async()=>({user:{_id:id,session:{channel}},scope:{systemRole}})};
    assert.equal((await send('GET','/by-teacher/'+id)).status,403);
    assert.equal((await send('POST',groupRoute,group)).status,403);
    assert.equal((await send('POST',submissions,query)).status,403);
    assert.equal((await send('POST',activity,edit)).status,403);
    assert.equal((await send('POST',book+'1/headers',{confirmed:false})).status,403);
    assert.equal((await send('POST',book+'1/headers',{confirmed:true,stamp:'b'.repeat(64)})).status,403);
    assert.equal((await send('POST',book+'1/codes',{confirmed:false})).status,403);
    assert.equal((await send('POST',book+'1/codes',{confirmed:true,stamp:'a'.repeat(64)})).status,403);
    assert.equal((await send('POST',book+'1/decisions',{decision:'approved',keys:['a'.repeat(64)],reason:'Test',confirmed:true})).status,403);
    assert.equal((await send('POST',book+'1/verify',{confirmed:true,keys:syncBody.keys})).status,403);
    assert.equal((await send('POST',book+'1/sync',syncBody)).status,403);
    assert.equal((await send('GET',book+'1/notice-recipients?kind=grades')).status,403);
    assert.equal((await send('POST',previewUrl,notice)).status,403);
    assert.equal((await send('POST',confirmUrl,confirm)).status,403);
    assert.equal((await send('GET',book+'1/daily')).status,403);
    assert.equal((await send('GET',book+'1/sync-preview')).status,403);
    assert.equal((await send('GET',book+'1/sheet')).status,403);
    assert.equal((await send('POST',book+'1/sheet',{url:'test',classRevision:1,revision:0,confirmed:false,choices:[]})).status,403);
    assert.equal((await send('GET',book+'1/audit')).status,403);
    if(channel==='mobile')assert.equal((await send('GET',book+'1/comparison')).status,403);
    if(channel==='mobile')assert.equal((await send('POST',drafts,draft)).status,403);
    assert.equal((await send('POST',exclusions,changes)).status,403);
    const google='/'+id+'/classroom';
    for(const suffix of ['', '/students','/work'])
      assert.equal((await send('GET',google+suffix)).status,403);
    assert.equal((await send('POST',google,{courseId:'fixture',revision:1})).status,403);
    assert.equal((await send('POST',google+'/students',{confirmed:true,revision:1,pairs:[{userId:'fixture',studentCode:'EST-1'}]})).status,403);
    assert.equal((await send('POST',google+'/work',{confirmed:true,ordinal:1,version:batch.version,
      items:[{id:'fixture',category:'practice',number:1,reviewedRecipients:false}]})).status,403);
    assert.equal((await send('GET',imports)).status,403);
    assert.equal((await send('POST',imports,batch)).status,403);
    assert.equal((await send('POST',route,change)).status,403);
    if (channel==='mobile') assert.equal((await send('GET',book+'3')).status,403);
    if (channel==='mobile') assert.equal((await send('GET',roster)).status,403);
    if (channel==='mobile') assert.equal((await send('GET','/by-course/'+id)).status,403);
    if (channel==='mobile') assert.equal((await send('GET','/by-subject/'+subject)).status,403);
    assert.equal((await send()).status,403);
    assert.equal((await send('POST','',assignment)).status,403);
  }
  assert.equal(events.length,105);
  assert.equal(events.filter(e=>e.action==='grade.audit' && e.ordinal===1).length,3);
  assert.ok(events.every(e=>e.status==='denied'));
  const spec=await (await fetch(url+'/api/docs.json')).json();
  const path='/api/v1/institutions/{id}/years/{year}/classes';
  assert.ok(spec.paths[path+'/by-subject/{subjectId}'].get);
  assert.ok(spec.paths[path+'/by-teacher/{teacherId}'].get);
  assert.ok(spec.paths[path+'/by-course/{courseId}'].get);
  assert.ok(spec.paths[path+'/{classId}/courses/{courseId}/roster'].get);
  assert.ok(spec.paths[path].get && spec.paths[path].post);
});

import {resolveLimits,applyLimits} from '../dist/modules/classes/annual-limits.js';

test('annual limits handle common legacy values, mixed classes and independent years',()=>{
  const row=()=>({gradingTerms:[1,2,3].map(periodId=>({periodId,categories:[
    {code:'practice',maxPoints:35,categoryId:'p'+periodId},
    {code:'exam',maxPoints:40,categoryId:'e'+periodId}]}))});
  const rows=[row(),row()];
  assert.equal(resolveLimits({},rows).practice,35);
  assert.equal(resolveLimits({},rows).mixed,false);
  rows[1].gradingTerms[2].categories[1].maxPoints=45;
  assert.equal(resolveLimits({},rows).mixed,true);
  const annual={annualPractice:39,annualExam:46,limitsRevision:2};
  const limits=resolveLimits(annual,[]);
  for(const entry of rows) applyLimits(entry,limits);
  assert.equal(resolveLimits(annual,rows).mixed,false);
  assert.equal(resolveLimits(annual,rows).revision,2);
  for(const entry of rows) for(const term of entry.gradingTerms) {
    assert.deepEqual(term.categories.map(c=>c.maxPoints),[39,46]);
    assert.equal(term.categories[0].categoryId,'p'+term.periodId);
  }
  assert.equal(resolveLimits({},[]).exam,45);
});

import {proposal} from '../dist/modules/classes/drafts.js';
import {savedCell as draftCell} from '../dist/modules/classes/gradebook.js';
test('M10.06 · drafts use direct points, guard assignment and owner confirmation',()=>{
  const c={status:'graded',original:32};
  for(const [value,score] of [['32,5',32.5],['0',1],['copy',2],['missing',1],['restore',32],['pending',undefined]])
    assert.equal(proposal(value,c,40,false).score,score);
  for(const status of ['missing','review','unassigned'])assert.throws(()=>proposal('15',{status},40,false));
  for(const value of ['41','-1','0.1','invalid'])assert.throws(()=>proposal(value,c,40,false));
  assert.throws(()=>proposal('copy',c,40,true));
  assert.throws(()=>proposal('copy',{status:'pendingDelivery'},40,false));
  assert.throws(()=>proposal('3',{...c,localExcluded:true},40,false));
  assert.throws(()=>proposal('3',{...c,draftStatus:'syncing'},40,false));
  assert.equal(draftCell({draft:{result:'pendingGrade',source:'manual'},published:{score:32}}).status,'pendingGrade');
});

test('M10.10 · class delegation separates comparison and adjustments and audits lost access',async()=>{
  const query=data=>({select(){return this},sort(){return this},session:async()=>data});
  const empty={find:()=>query([])};
  let permissions=['compareGrades'];
  const events=[];
  const group={courseIds:[],gradingTerms:[{periodId:'term',categories:[]}],revision:1,subjectId:'subject',
    grants:[{membershipId:'someone-else',permissions:['prepareAdjustments']},{membershipId:'member',permissions}]};
  const models={institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    periods:{find:()=>query([1,2,3].map(ordinal=>({academicYear:2026,ordinal,isCurrent:ordinal===1}))),
      findOne:()=>query({id:'term',_id:'term'})},
    memberships:{findOne:()=>query({_id:'member',id:'member'})},
    classes:{findOne:q=>{
      const permission=q.grants?.$elemMatch.permissions;
      const allowed=!permission || (typeof permission==='string'?permissions.includes(permission):permissions.some(p=>permission.$in.includes(p)));
      return query(allowed?group:null);
    }},
    subjects:{exists:()=>query(true)},courses:empty,users:empty,grades:empty,gradeHistory:empty,importRows:empty,assessments:empty,
    auditEvents:class{constructor(event){this.event=event}async save(){events.push(this.event)}}};
  const service=new ClassesService({models,transaction:fn=>fn({})},
    {authenticate:async()=>({user:{_id:'assistant',session:{channel:'web'}},scope:{systemRole:'assistant'}})},null);
  const path={id:'school',year:'2026',classId:'group',ordinal:'2'};
  assert.equal((await service.gradebook('',path,true)).canEdit,false);
  await assert.rejects(service.drafts('',path,{}),{status:403});
  permissions.splice(0,1,'prepareAdjustments');
  assert.equal((await service.gradebook('',path)).canEdit,true);
  await assert.rejects(service.gradebook('',path,true),{status:404});
  permissions.length=0;
  await assert.rejects(service.gradebook('',path),{status:404});
  assert.deepEqual(events.map(e=>e.status),['success','denied','success','denied','denied']);
  assert.ok(events.every(e=>e.ordinal===2 && e.classId==='group' && e.actorRole==='assistant'));
});

import {createRequire} from 'node:module';
import {syncPreview as buildPreview} from '../dist/modules/sheets/preview.js';
import {sendGrades} from '../dist/modules/sheets/send.js';
const requireForSync=createRequire(import.meta.url);
for(const scenario of ['success','publish','daily revoked','daily snapshot','changed','last edit','revoked','revoked later','unknown','pending','moved','withdrawn','wrong password']){
  test('M11.08 · controlled sync with synthetic data · '+scenario,async t=>{
    const path={id:'institution',year:'2026',classId:'c',ordinal:'3'};
    const link={tabTitle:'3A-D',tabId:0,courseId:'a'};
    const scope={fileId:'s'.repeat(32),classId:'c',ordinal:3,subject:'Diseño Gráfico',course:'course',classRevision:1,
      links:[link],courses:[{id:'a',grade:3,section:'A'}],activities:[{code:'TP01',category:'practice',externalId:'classroom:course:w'}]};
    const student={studentCode:'EST-1',displayName:'Alumno ficticio',enrolled:true};
    const roster={...scope,targets:[{...link,students:[student]}]};
    const grade={gradeId:'g',historyId:'h',draftStatus:'pending',revision:1,draftRevision:1,status:'graded',draft:15};
    const book={activities:[{code:'TP01',id:'a',category:'practice',title:'Boceto',max:40,linked:true}],
      students:[{...student,seatId:'seat',cells:[grade]}]};
    const source={topics:[{topicId:'t',name:'3er Trimestre'}],works:[{id:'w',topicId:'t',title:'Boceto'}]};
    const headers=[['3er Trimestre'],['Tercero A'],[],[],[],['','EST-1','Alumno ficticio']];
    Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
    Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
    headers[4][12]='P1 Boceto';
    const values=headers.map(r=>r.map(v=>({formattedValue:v,userEnteredValue:{stringValue:v}})));
    const grids=[{tabId:0,sheetId:0,title:'3A-D',values,merges:[]}];
    const key=buildPreview(scope,roster,book,source,grids).students[0].cells[0].key;
    assert.ok(key);
    if(scenario!=='pending')Object.assign(grade,{approvalId:'item',draftStatus:'approved',approvalStamp:key});
    const item={_id:'item',ownerUserId:'owner',decision:'approved',fingerprint:key,reviewBatchId:'batch',gradeId:'g',gradeHistoryId:'h',score:15,
      fileId:scope.fileId,revision:1,tabId:0,cell:'M6',studentCode:'EST-1',decidedAt:new Date(0)};
    const query=x=>({session:async()=>x});
    let mapping,attempt,requests=0,reads=0;
    const models={
      periods:{findOne:()=>query({_id:'period'})},
      reviewItems:{find:q=>query(scenario==='revoked' || q.ownerUserId!=='owner'?[]:[item])},
      reviewBatches:{find:()=>query([{_id:'batch'}])},
      gradeHistory:{find:()=>query([{_id:'h',gradeId:'g',revision:1,score:15,sequence:1,result:'graded'}]),insertMany:async rows=>assert.deepEqual(rows.map(r=>r.action),['verified','published'])},
      classes:{updateOne:async()=>{scope.classRevision++;return {matchedCount:1}}},
      sheetMappings:{find:()=>query([mapping]),insertMany:async rows=>{mapping=rows[0];assert.equal(mapping.columns[0].column,'M')}},
      syncAttempts:{find:()=>query(attempt?[attempt]:[]),bulkWrite:async ops=>{
        Object.assign(attempt,ops[0].updateOne.update.$set);return {matchedCount:1}},insertMany:async rows=>{attempt=rows[0]},updateMany:async(_,u)=>{
        Object.assign(attempt,u.$set);return {matchedCount:1}}},
      grades:{bulkWrite:async ops=>{
        const set=ops[0].updateOne.update.$set;
        if(set.published){grade.published=set.published.score;delete grade.draftStatus;return {matchedCount:1}}
        assert.deepEqual(Object.keys(set),['draft.status','latestSyncAttemptId']);
        grade.draftStatus=set['draft.status'];grade.attemptId=String(set.latestSyncAttemptId);return {matchedCount:1}},
        updateMany:async(_,u)=>{grade.draftStatus=u.$set['draft.status']}},
      auditEvents:class{constructor(e){assert.ok(!JSON.stringify(e).includes('mock-secret'))}async save(){}}
    };
    const db={models,transaction:fn=>fn({})};
    const auth={authenticate:async()=>({user:{_id:{toString:()=>'owner'},session:{channel:'web'}},scope:{systemRole:'owner'}}),
      confirmOwner:async()=>{if(scenario==='wrong password')throw new Error();return new Date()}};
    const google={work:async()=>source,sheetSnapshot:async()=>{
      if(++reads===2){
        if(scenario==='revoked later')item.decision='superseded';
        if(scenario==='changed')values[5][12]={userEnteredValue:{numberValue:8}};
        if(scenario==='moved')values.splice(5,0,[]);
        if(scenario==='withdrawn')book.students=[];
      }
      if(reads===3 && scenario==='last edit')values[5][12]={userEnteredValue:{formulaValue:'=5'}};
      return grids;
    },sendApproved:async(_,file,rows)=>sendGrades('test',file,rows)};
    t.mock.method(globalThis,'fetch',async(_,init)=>{
      requests++;if(scenario==='unknown')throw new Error();
      const update=JSON.parse(init.body).requests[0].updateCells;
      assert.deepEqual(update.start,{sheetId:0,rowIndex:5,columnIndex:12});
      return Response.json({spreadsheetId:scope.fileId,replies:[{}]});
    });
    for(const [module,method,result] of [['sheets/headers','headerScope',scope],['sheets/codes','codeScope',roster],['classes/gradebook','readGradebook',book]]){
      t.mock.method(requireForSync('../dist/modules/'+module+'.js'),method,async()=>structuredClone(result));
    }
    const service=new ClassesService(db,auth,google);
    const run=()=>service.syncGrades('cookie',path,{confirmed:true,keys:[key],password:'mock-secret'});
    if(scenario.startsWith('daily')){
      let calls=0;
      const events=[];
      models.auditEvents=class{constructor(event){events.push(event)}async save(){}};
      const login=auth.authenticate;
      auth.authenticate=async()=>{
        const actor=await login();
        if(++calls===3 && scenario==='daily revoked')actor.scope.systemRole='assistant';
        return actor;
      };
      const summary=service.previewSync('cookie',path,undefined,true);
      if(scenario==='daily revoked'){
        await assert.rejects(summary,{status:403});
        assert.equal(events[0].status,'denied');
      }else{
        assert.equal((await summary).approved,1);
        assert.equal(events[0].affectedCount,0);
      }
      assert.equal(events[0].action,'review.daily');
      assert.equal(requests,0);
      assert.equal(attempt,undefined);
      assert.equal(grade.published,undefined);
      return;
    }
    if(scenario==='publish'){
      book.averageVisible={practice:false};
      await run();
      values[5][12]={userEnteredValue:{numberValue:15}};
      const verify=()=>service.verifyGrades('cookie',path,{confirmed:true,keys:[key]});
      google.sheetSnapshot=async()=>{throw new Error('offline')};
      await assert.rejects(verify);
      assert.equal(attempt.status,'written');
      assert.equal(grade.published,undefined);
      google.sheetSnapshot=async()=>grids;
      assert.equal((await verify()).published,1);
      assert.equal(attempt.status,'verified');
      assert.equal(grade.published,15);
      assert.equal((await verify()).published,0);
      assert.equal(requests,1);
      return;
    }
    if(scenario==='success'){
      assert.deepEqual(await run(),{written:1,unchanged:0,awaitingVerification:1});
      assert.equal(attempt.status,'written');assert.equal(grade.draftStatus,'syncing');
      await assert.rejects(run);
    }else await assert.rejects(run);
    assert.equal(requests,['success','unknown'].includes(scenario)?1:0);
    if(['changed','withdrawn','moved','last edit','revoked later'].includes(scenario)){
      assert.equal(attempt.status,'failed');assert.equal(grade.draftStatus,'approved');
    }
    if(scenario==='unknown'){assert.equal(attempt.status,'unknown');assert.equal(grade.draftStatus,'syncing');}
    if(scenario==='wrong password')assert.equal(reads,0);
    assert.equal(grade.published,undefined);
  });
}

import {reviewDue,dailySummary,DailyController} from '../dist/modules/reviews/daily.js';
test('M11.10 · Bolivia schedule is opt-in and daily summary exposes no approval keys',async()=>{
  const config={automationEnabled:true,reviewTime:'20:00',timeZone:'America/La_Paz'};
  const date=new Date('2027-01-01T00:00:00Z');
  assert.equal(reviewDue(config,new Date(+date-1)),false);
  assert.equal(reviewDue(config,date),true);
  assert.equal(reviewDue({...config,automationEnabled:false},date),false);
  assert.equal(reviewDue(config,new Date(+date+4*3600000)),false);
  const summary=dailySummary({activities:[{code:'P1'}],students:[{name:'Ejemplo',tab:'3A-D',cells:[
    {decision:'pending',published:12,current:12,proposal:20,key:'private'},{decision:'syncing',status:'conflict'},{status:'excluded'}]}]});
  assert.deepEqual(summary.changes,[{student:'Ejemplo',tab:'3A-D',activity:'P1',previous:12,current:12,proposal:20}]);
  assert.equal(summary.verifying,1);assert.equal(summary.conflicts,0);
  for(const [systemRole,channel] of [['assistant','web'],['owner','mobile'],['student','mobile']]){
    const controller=new DailyController({}, {authenticate:async()=>({user:{session:{channel}},scope:{systemRole}})});
    await assert.rejects(controller.trial('x'),{status:403});
    await assert.rejects(controller.scheduled('x'),{status:403});
  }
});

test('M11.10 · manual review of linked classes leaves the schedule disabled',async()=>{
  const settings={activeAcademicYear:2026,automationEnabled:false,timeZone:'America/La_Paz',reviewTime:'20:00'};
  const db={models:{institutions:{find:async()=>[{id:'school',settings,name:'Test'}]},
    periods:{find:async()=>[{ordinal:3,sheetFileId:'test',sheetDestinations:[
      {classId:'c',tabTitle:'3A-D'},{classId:'c',tabTitle:'3B-D'}]}]}}};
  const controller=new DailyController(db,{authenticate:async()=>({user:{session:{channel:'web'}},scope:{systemRole:'owner'}})});
  assert.deepEqual((await controller.scheduled('x')).groups,[]);
  const result=await controller.trial('x');
  assert.equal(result.groups.length,1);
  assert.match(result.groups[0].name,/3A-D .*3B-D/);
  assert.equal(settings.automationEnabled,false);
});
