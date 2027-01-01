import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {linkedAlert,sendExpo} from '../dist/modules/notifications/push.js';

test('M16.04 · alert includes only opaque routing data and generic text',()=>{
  assert.deepEqual(linkedAlert('fake','notice','period'),{
    to:'fake',title:'Notika',body:'Tienes un nuevo mensaje. Abre Notika para consultarlo.',
    data:{notificationId:'notice',periodId:'period'},
  });
});

test('Expo sends once and distinguishes a ticket from an unknown result',async()=>{
  const message={to:'fake',title:'Notika',body:'Aviso'};
  for(const [ticket,status] of [[{status:'ok',id:'test'},'accepted'],[{},'uncertain'],
    [{status:'error',details:{error:'DeviceNotRegistered'}},'DeviceNotRegistered']]){
    let calls=0;
    const result=await sendExpo(message,async (_,options)=>{
      calls++;
      const body=JSON.parse(options.body);
      assert.equal(body.length,1);
      assert.equal(body[0].channelId,'notika');
      return Response.json({data:[ticket]});
    });
    assert.equal(calls,1);
    assert.equal(result,status);
  }
  assert.equal(await sendExpo(message,async()=>{throw Error('timeout')}),'uncertain');
});
import {registerModels} from '../dist/database/models.js';
import {noticeRecords} from '../dist/modules/notifications/notice-records.js';
import {noticeTargets,noticeChannels,checkNotice,gradeNotice,inboxAccess,canReviewDispatches,retryNotice} from '../dist/modules/notifications/notice-rules.js';

const selection={kind:'grades',classId:'design',courseIds:['A'],selectedUsers:['student','other']};
const publication={activityId:'P1',gradeId:'one',version:1,assigned:true,verified:true,notified:false};
const person={userId:'student',enrollmentId:'seat',courseId:'A',classId:'design',
  activeAccount:true,enrolled:true,publications:[publication]};
const targets=noticeTargets(selection,[person]);
const plan={kind:'grades',classId:'design',periodId:'third',subject:'Diseño Gráfico',...gradeNotice('Diseño Gráfico'),includePush:false,targets};
const owner={role:'owner',active:true,channel:'web'};

const connection=mongoose.createConnection();
test.after(()=>connection.destroy());
const {notificationBatches:Batch,notifications:Notice}=registerModels(connection);
const id=()=>new mongoose.Types.ObjectId().toString();
function sample(kind='grades'){
  const actor={...owner,userId:id()};
  const current={...plan,classId:id(),periodId:id(),kind,includePush:true,
    ...(kind==='announcement'?{title:'Materiales',message:'Traer lápices.'}:{}),
    targets:[1,2].map(version=>({userId:id(),enrollmentId:id(),courseId:id(),
      gradeVersions:kind==='grades'?[{gradeId:id(),version}]:[]}))};
  const verified=new Map(current.targets.flatMap(t=>t.gradeVersions.map(v=>[v.gradeId,
    {userId:t.userId,classEnrollmentId:t.enrollmentId,version:v.version}])));
  const records=()=>noticeRecords(actor,'trial',true,current,current,verified);
  return {actor,current,records,verified};
}

test('M13.02 · reject missing, superseded or foreign verified publications',()=>{
  for(const patch of [{userId:id()},{classEnrollmentId:id()},{version:3},null]){
    const {records,verified}=sample();
    const [gradeId,source]=verified.entries().next().value;
    if(patch)Object.assign(source,patch);
    else verified.delete(gradeId);
    assert.throws(records,/Publication does not match recipient/);
  }
});

test('M13.02 · global owner, context and individual versions survive model validation',async()=>{
  const {actor,current,records}=sample();
  const {batch,recipients}=records();
  const doc=new Batch(batch);
  await doc.validate();
  const ref=Batch.schema.path('adminId').options.ref;
  assert.equal(ref.call(doc),'users');
  assert.equal(String(doc.adminId),actor.userId);
  assert.equal(String(doc.periodId),current.periodId);
  assert.equal(String(doc.classId),current.classId);
  assert.deepEqual([...doc.channels],['inbox','push']);
  assert.equal(recipients.length,2);
  for(const [i,r] of recipients.entries()){
    const item=new Notice(r);
    await item.validate();
    assert.ok(item.notificationBatchId.equals(doc._id));
    assert.equal(String(item.userId),current.targets[i].userId);
    assert.equal(String(item.classEnrollmentId),current.targets[i].enrollmentId);
    assert.equal(item.gradeVersions.length,1);
    assert.equal(String(item.gradeVersions[0].gradeId),current.targets[i].gradeVersions[0].gradeId);
    assert.equal(item.gradeVersions[0].version,i+1);
  }
});

test('M13.02 · legacy membership and recipient remain readable without new defaults',async()=>{
  const old=new Batch({adminId:id(),requestId:'legacy',channels:['inbox'],message:'Aviso',authorizedAt:new Date()});
  await old.validate();
  assert.equal(Batch.schema.path('adminId').options.ref.call(old),'memberships');
  assert.equal(old.authorType,undefined);
  const recipient=new Notice({notificationBatchId:old._id,userId:id(),status:'delivered',deliveredAt:new Date()});
  await recipient.validate();
  assert.equal(recipient.kind,undefined);
});

test('M13.02 · reject incomplete author, context, edited grade text and push without inbox',async()=>{
  const {batch}=sample().records();
  for(const key of ['authorType','adminId','requestId','classId','periodId','title','subject','kind','authorizedAt'])
    await assert.rejects(new Batch({...batch,[key]:undefined}).validate(),{name:'ValidationError'});
  for(const patch of [{authorType:'assistant'},{channels:['push']},{channels:['inbox','inbox']},
    {message:'Puntaje 20'},{title:'Cambiar'}])
    await assert.rejects(new Batch({...batch,...patch}).validate(),{name:'ValidationError'});
});

test('M13.02 · announcements have no grade versions, grade notices require unique versions',async()=>{
  const {batch,recipients}=sample('announcement').records();
  await new Batch(batch).validate();
  await new Notice(recipients[0]).validate();
  assert.ok(!('gradeVersions' in recipients[0]));
  const [grade]=sample().records().recipients;
  await assert.rejects(new Notice({...recipients[0],gradeVersions:grade.gradeVersions}).validate());
  for(const gradeVersions of [undefined,[],[...grade.gradeVersions,...grade.gradeVersions],[{gradeId:id(),version:0}]])
    await assert.rejects(new Notice({...grade,gradeVersions}).validate());
});

test('M13.02 · inbox timestamps follow delivery and reading order',async()=>{
  const [item]=sample().records().recipients;
  const deliveredAt=new Date(100),readAt=new Date(200);
  await new Notice({...item,status:'read',deliveredAt,readAt}).validate();
  for(const patch of [{status:'read',deliveredAt},{status:'delivered'},{status:'pending',readAt},
    {status:'read',deliveredAt,readAt:new Date(50)},{classEnrollmentId:undefined},{courseId:undefined}])
    await assert.rejects(new Notice({...item,...patch}).validate());
});

test('M13.02 · no records without authorization or for duplicate recipients or grades',()=>{
  const {actor,current,records,verified}=sample();
  assert.throws(()=>noticeRecords(actor,'x',false,current,current,verified));
  assert.throws(()=>noticeRecords({...actor,role:'assistant'},'x',true,current,current,verified));
  assert.throws(()=>noticeRecords(actor,'x',true,current,{...current,includePush:false},verified));
  const [a,b]=current.targets;
  b.gradeVersions=a.gradeVersions;
  assert.throws(records,/Duplicate grade/);
  b.userId=a.userId;
  assert.throws(records,/Duplicate recipient/);
});

test('M13.01 · dispatch history is owner-only and retries must match the original request',()=>{
  assert.equal(canReviewDispatches(owner),true);
  assert.equal(canReviewDispatches({...owner,role:'assistant'}),false);
  assert.equal(retryNotice(structuredClone(plan),plan),'reuse');
  assert.equal(retryNotice({...plan,targets:[]},plan),'conflict');
  assert.equal(retryNotice({...plan,includePush:true},plan),'conflict');
});

test('M13.01 · only announcements have editable text',()=>{
  assert.equal(plan.message,'Tienes nuevas calificaciones en Diseño Gráfico. Abre Notika para consultarlas.');
  const altered={...plan,message:'Mi nota es 35'};
  assert.equal(checkNotice(owner,true,altered,altered),'review');
  const custom={...plan,kind:'announcement',title:'Materiales',message:'Traer lápices',
    targets:noticeTargets({...selection,kind:'announcement'},[person])};
  assert.equal(checkNotice(owner,true,custom,custom),'ready');
});

test('M13.01 · a transfer preserves the personal inbox without granting access to old grades',()=>{
  const actor={userId:'student',channel:'mobile',active:true,student:true};
  const notice={userId:'student',kind:'grades',delivered:true};
  assert.deepEqual(inboxAccess(actor,notice,false),{visible:true,openGrades:false});
  assert.equal(inboxAccess(actor,notice,true).openGrades,true);
  assert.equal(inboxAccess(actor,{...notice,kind:'announcement'},true).openGrades,false);
  assert.equal(inboxAccess(actor,{...notice,delivered:false},true).visible,false);
  for(const patch of [{userId:'other'},{active:false},{channel:'web'},{student:false}])
    assert.deepEqual(inboxAccess({...actor,...patch},notice,true),{visible:false,openGrades:false});
});

test('M13.01 · one inbox item per student for all selected published versions',()=>{
  const publications=[publication,publication,{...publication,gradeId:'two',activityId:'P2'},
    {...publication,gradeId:'three',activityId:'E1'}];
  const roster=[{...person,publications}];
  const all=noticeTargets(selection,roster);
  assert.equal(all.length,1);
  assert.equal(all[0].gradeVersions.length,3);
  assert.deepEqual(noticeTargets({...selection,activityId:'P1'},roster),targets);
  assert.throws(()=>noticeTargets(selection,[person,person]),/Ambiguous/);
});

test('M13.01 · no new notice until a new version is verified',()=>{
  for(const patch of [{notified:true},{verified:false},{assigned:false}]){
    assert.deepEqual(noticeTargets(selection,[{...person,publications:[{...publication,...patch}]}]),[]);
  }
  const updated=noticeTargets(selection,[{...person,publications:[{...publication,version:2}]}]);
  assert.deepEqual(updated[0].gradeVersions,[{gradeId:'one',version:2}]);
  assert.equal(checkNotice(owner,true,plan,{...plan,targets:updated}),'review');
});

test('M13.01 · exclude other specialties, parallels, inactive and unselected accounts',()=>{
  for(const patch of [{courseId:'B'},{classId:'music'},{activeAccount:false},{enrolled:false},{userId:'unselected'}]){
    assert.deepEqual(noticeTargets(selection,[{...person,...patch}]),[]);
  }
});

test('M13.01 · announcements do not depend on grades or consume their versions',()=>{
  for(const publications of [[],[publication]]){
    const result=noticeTargets({...selection,kind:'announcement'},[{...person,publications}]);
    assert.deepEqual(result[0].gradeVersions,[]);
    assert.deepEqual(noticeTargets(selection,[person]),targets);
  }
});

test('M13.01 · explicit owner confirmation and a fresh review after transfers or edits',()=>{
  assert.equal(checkNotice(owner,false,plan,plan),'preview');
  assert.equal(checkNotice(owner,true,plan,plan),'ready');
  for(const patch of [{active:false},{role:'assistant'},{role:'student'},{channel:'mobile'}])
    assert.equal(checkNotice({...owner,...patch},true,plan,plan),'denied');
  for(const patch of [{periodId:'second'},{includePush:true},{message:'Edit'},{targets:[]},
    {targets:noticeTargets(selection,[{...person,enrollmentId:'new'}])}])
    assert.equal(checkNotice(owner,true,plan,{...plan,...patch}),'review');
});

test('M13.01 · the inbox is independent of push permissions and device state',()=>{
  const device={active:true,pushEnabled:true,hasToken:true};
  assert.deepEqual(noticeChannels(true,device),{inbox:true,push:true});
  assert.deepEqual(noticeChannels(false,device),{inbox:true,push:false});
  for(const patch of [{active:false},{pushEnabled:false},{hasToken:false}])
    assert.deepEqual(noticeChannels(true,{...device,...patch}),{inbox:true,push:false});
});

import {build} from '../fixtures/build.mjs';
import {resolveRecipients} from '../dist/modules/notifications/recipients.js';

function recipientFixture(){
  const data=mongoose.mongo.BSON.EJSON.deserialize(build());
  const matches=(doc,filter)=>Object.entries(filter).every(([key,cond])=>{
    if(key==='$or')return cond.some(f=>matches(doc,f));
    const values=key.split('.').reduce((list,k)=>list.flatMap(x=>x?.[k]),[doc]);
    if(cond?.$exists!==undefined)return values.some(x=>x!==undefined)===cond.$exists;
    if(cond?.$ne!==undefined)return !values.some(x=>String(x)===String(cond.$ne));
    if(cond?.$in)return values.some(x=>cond.$in.some(v=>String(v)===String(x)));
    if(cond?.$lte)return values.some(x=>x<=cond.$lte);
    if(cond?.$gt)return values.some(x=>x>cond.$gt);
    return values.some(x=>cond==null?x==null:String(x)===String(cond));
  });
  const query=rows=>({limit:n=>rows.slice(0,n),sort(){return this},select(){return this},session:async()=>rows,
    then(resolve,reject){return Promise.resolve(rows).then(resolve,reject)}});
  const models={};
  for(const [name,rows] of Object.entries(data)){
    for(const r of rows)r.id=String(r._id);
    models[name]={find:f=>query(rows.filter(r=>matches(r,f))),findOne:f=>query(rows.find(r=>matches(r,f)))};
  }
  const path={id:data.institutions[0].id,classId:data.classes[0].id,year:'2026',ordinal:'3'};
  const run=(q={},p={})=>resolveRecipients(models,{}, {...path,...p},{kind:'grades',...q},'owner');
  return {data,run,models,path};
}

test('M13.03 · active class roster, distinct students, version and course filters',async()=>{
  const {run,data}=recipientFixture();
  const {view,targets,verifiedGrades}=await run();
  assert.equal(view.eligibleCount,3);
  assert.equal(view.recipientCount,2);
  assert.equal(view.pendingCount,9);
  assert.equal(verifiedGrades.size,9);
  assert.equal(targets.length,2);
  assert.doesNotMatch(JSON.stringify(view),/score|gradeVersions|identityNumber|published|syncAttempt/i);
  const a=await run({courseId:data.courses[0].id});
  assert.equal(a.view.pendingCount,5);
  const p2=data.assessments.find(a=>a.code==='P2');
  const filtered=await run({activityId:p2.id});
  assert.equal(filtered.view.recipientCount,1);
  assert.equal(filtered.targets[0].gradeVersions[0].version,2);
  const notices=await run({kind:'announcement'});
  assert.equal(notices.view.recipientCount,3);
  assert.equal(notices.verifiedGrades.size,0);
});

test('M13.03 · prior deliveries and retries reserve only the same student and version',async()=>{
  const {run,data}=recipientFixture();
  const activityId=data.assessments.find(a=>a.code==='P2').id;
  const {targets:[p]}=await run({activityId});
  const notice={userId:p.userId,gradeVersions:[{...p.gradeVersions[0],version:1}]};
  data.notifications.push(notice);
  assert.equal((await run({activityId})).view.pendingCount,1);
  notice.gradeVersions=p.gradeVersions;
  for(const status of ['delivered','read','pending','failed']){
    notice.status=status;
    assert.equal((await run({activityId})).view.pendingCount,0);
  }
  notice.userId='someone-else';
  assert.equal((await run({activityId})).view.pendingCount,1);
});

test('M13.03 · inactive accounts, transfer, withdrawn enrollment and wrong specialty',async()=>{
  for(const change of [
    d=>d.users.find(u=>u.studentCode==='EST-000103').active=false,
    d=>d.classEnrollments[2].endsAt=new Date(0),
    d=>d.enrollments[2].status='transferred',
    d=>d.classEnrollments[2].specialtyBlockCode='OTHER',
    d=>d.memberships.find(m=>m.id===String(d.classEnrollments[2].studentMembershipId)).active=false
  ]){
    const {run,data}=recipientFixture();
    change(data);
    assert.equal((await run()).view.pendingCount,4);
    assert.equal((await run({kind:'announcement'})).view.recipientCount,2);
  }
});

test('M13.03 · only verified publications, independent of a newer draft',async()=>{
  const {run,data}=recipientFixture();
  const a=data.assessments.find(a=>a.code==='P2');
  const g=data.grades.find(x=>String(x.assessmentId)===a.id && x.published);
  const count=async()=>(await run({activityId:a.id})).view.pendingCount;
  g.draft={score:40,status:'pending'};
  assert.equal(await count(),1);
  a.excludedSeats=[g.classEnrollmentId];
  assert.equal(await count(),0);
  a.excludedSeats=[];
  const attempt=data.syncAttempts.find(x=>x.id===String(g.published.syncAttemptId));
  attempt.readScore=5;
  assert.equal(await count(),0);
  attempt.readScore=g.published.score;
  attempt.studentCode='EST-000102';
  assert.equal(await count(),0);
});

test('M13.03 · reject foreign activities and courses, and announcements with activity',async()=>{
  const {run,data}=recipientFixture();
  await assert.rejects(run({activityId:data.assessments.at(-1).id}),{status:404});
  await assert.rejects(run({courseId:id()}),{status:404});
  await assert.rejects(run({kind:'announcement',activityId:id()}),{status:400});
  data.periods.forEach(p=>p.isCurrent=p.ordinal===2);
  for(const kind of ['grades','announcement']){
    const {view}=await run({kind});
    assert.equal(view.currentOrdinal,2);
    assert.equal(view.ordinal,3);
    assert.equal(view.recipientCount,kind==='grades'?2:3);
  }
});

import {ClassesService} from '../dist/modules/classes/classes.service.js';
test('M13.03 · recheck the administrator and audit only the recipient count',async()=>{
  for(const revoked of [false,true]){
    const {models,path}=recipientFixture();
    const events=[];
    models.auditEvents=class{constructor(event){this.event=event}async save(){events.push(this.event)}};
    const db={models,transaction:fn=>fn({})};
    let calls=0;
    const auth={authenticate:async()=>({user:{_id:'owner',session:{channel:'web'}},
      scope:{systemRole:++calls===2 && revoked?'assistant':'owner'}})};
    const response=new ClassesService(db,auth,{}).recipients('cookie',path,{kind:'grades'});
    if(revoked)await assert.rejects(response,{status:403});
    else assert.equal((await response).recipientCount,2);
    assert.equal(events.length,1);
    assert.equal(events[0].status,revoked?'denied':'success');
    assert.equal(events[0].affectedCount,revoked?undefined:2);
    assert.equal(events[0].action,'notice.recipients');
    assert.doesNotMatch(JSON.stringify(events),/studentCode|gradeVersions|score/i);
  }
});

function dispatchFixture(){
  const {data,models,path}=recipientFixture();
  const admin=id(),events=[];
  const group=data.classes[0];
  group.revision=1;
  const session={};
  models.classes.updateOne=async(filter,update,options)=>{
    assert.equal(options.session,session);
    if(group.revision!==filter.revision)return {matchedCount:0};
    group.revision+=update.$inc.revision;
    return {matchedCount:1};
  };
  for(const [key,Model] of [['notificationBatches',Batch],['notifications',Notice]]){
    models[key].insertMany=async(rows,options)=>{
      assert.equal(options.session,session);
      for(const row of rows){
        const doc=new Model(row);
        await doc.validate();
        data[key].push(doc.toObject());
      }
    };
  }
  models.notifications.updateMany=async(filter,update)=>{
    const found=await models.notifications.find(filter);
    found.forEach(row=>Object.assign(row,update.$set));
    return {modifiedCount:found.length};
  };
  models.notifications.countDocuments=q=>({session:async()=>data.notifications.filter(n=>
    String(n.notificationBatchId)===String(q.notificationBatchId)).length});
  models.auditEvents=class{constructor(event){this.event=event}async save(){events.push(this.event)}};
  const db={models,transaction:async fn=>{
    const [b,n,r]=[data.notificationBatches.length,data.notifications.length,group.revision];
    try{return await fn(session);}
    catch(error){
      data.notificationBatches.length=b;data.notifications.length=n;group.revision=r;throw error;
    }
  }};
  const auth={authenticate:async()=>({user:{_id:admin,session:{channel:'web'}},scope:{systemRole:'owner'}})};
  const service=new ClassesService(db,auth,{});
  const input={kind:'grades',includePush:true,userIds:data.users.filter(u=>u.studentCode).slice(0,3).map(u=>u.id)};
  const preview=(q=input)=>service.previewNotice('cookie',path,q);
  const confirm=(p,q=input)=>service.confirmNotice('cookie',path,{...q,confirmed:true,requestId:p.requestId,stamp:p.stamp});
  return {input,preview,confirm,auth,data,models,events,db,service,path};
}

test('M13.04 · preview has no deliveries, confirm groups versions and repeat returns the saved result',async()=>{
  const {input,preview,confirm,data,events}=dispatchFixture();
  const p=await preview();
  assert.equal(p.recipientCount,2);
  assert.equal(p.pendingCount,9);
  assert.equal(p.exclusions[0].reason,'noPendingGrades');
  assert.deepEqual(p.channels,['inbox','push']);
  assert.doesNotMatch(JSON.stringify(p),/gradeVersions|score|pushToken|identityNumber/);
  assert.equal(data.notificationBatches.length,1);
  assert.equal(data.notifications.length,1);
  const result=await confirm(p);
  assert.equal(result.replayed,false);
  assert.equal(result.recipientCount,2);
  assert.equal(data.notifications.length,3);
  assert.deepEqual(data.notifications.slice(1).map(n=>n.gradeVersions.length).sort(),[4,5]);
  assert.ok(data.notifications.slice(1).every(n=>n.status==='delivered' && n.deliveredAt && !n.readAt));
  assert.deepEqual(await confirm(p,{...input,userIds:[...input.userIds].reverse()}),{...result,replayed:true});
  await assert.rejects(confirm(p,{...input,includePush:false}),{status:409});
  assert.equal(data.notificationBatches.length,2);
  assert.equal(data.notifications.length,3);
  const empty=await preview();
  assert.equal(empty.recipientCount,0);
  assert.equal(empty.stamp,undefined);
  assert.deepEqual(events.slice(0,3).map(e=>e.action),['notice.preview','notice.confirm','notice.replay']);
});

test('M13.04 · announcement includes only selected students, no push and no grade consumption',async()=>{
  const {input,preview,confirm,data}=dispatchFixture();
  const q={kind:'announcement',userIds:[input.userIds[0],id()],title:'Materiales',message:'Traer lápices',includePush:false};
  const p=await preview(q);
  assert.equal(p.exclusions[0].reason,'ineligible');
  assert.deepEqual(p.channels,['inbox']);
  assert.equal(p.recipientCount,1);
  await assert.rejects(confirm(p,{...q,message:'Cambio'}),{status:409});
  await confirm(p,q);
  assert.equal(data.notifications.at(-1).gradeVersions,undefined);
  assert.equal((await preview()).pendingCount,9);
  await assert.rejects(preview({...input,title:'Nota'}),{status:400});
});

test('M13.04 · stale selection, transfers, forged confirmation and concurrent publication stop the batch',async()=>{
  for(const change of [
    ({data})=>data.enrollments[2].status='transferred',
    ({data})=>data.users.find(u=>u.studentCode==='EST-000103').active=false,
    ({data})=>data.grades.find(g=>g.published && g.id!==data.grades[0].id).published.version=0,
    ({input})=>input.userIds.pop(),
    (_,p)=>p.stamp='0'.repeat(64),
    ({models})=>models.classes.updateOne=async()=>({matchedCount:0}),
  ]){
    const f=dispatchFixture(),p=await f.preview();
    change(f,p);
    await assert.rejects(f.confirm(p),{status:409});
    assert.equal(f.data.notificationBatches.length,1);
    assert.equal(f.data.notifications.length,1);
  }
});

test('M13.04 · competing previews cannot consume the same versions twice',async()=>{
  const f=dispatchFixture();
  const a=await f.preview(),b=await f.preview();
  assert.notEqual(a.requestId,b.requestId);
  await f.confirm(a);
  await assert.rejects(f.confirm(b),{status:409});
  assert.equal(f.data.notifications.length,3);
});

test('M13.04 · revocation and interrupted insert leave no partial delivery',async()=>{
  const f=dispatchFixture(),p=await f.preview();
  const login=f.auth.authenticate;
  let calls=0;
  f.auth.authenticate=async()=>{
    const actor=await login();
    if(++calls===2)actor.scope.systemRole='assistant';
    return actor;
  };
  await assert.rejects(f.confirm(p),{status:403});
  f.auth.authenticate=login;
  const insert=f.models.notifications.insertMany;
  f.models.notifications.insertMany=async(rows,options)=>{await insert(rows.slice(0,1),options);throw Error('interrupted')};
  await assert.rejects(f.confirm(p),/interrupted/);
  assert.equal(f.data.notificationBatches.length,1);
  assert.equal(f.data.notifications.length,1);
  f.models.notifications.insertMany=insert;
  assert.equal((await f.confirm(p)).recipientCount,2);
});

test('M13.06 · a class without activities can send a durable announcement without consuming grades',async()=>{
  const {preview,confirm,data}=dispatchFixture();
  const before=await preview();
  const courseId=data.courses[0].id;
  const userId=before.recipients.find(r=>r.courseId===courseId).userId;
  const activities=data.assessments.splice(0);
  assert.equal((await preview()).pendingCount,0);
  const q={kind:'announcement',courseId,userIds:[userId],title:'Materiales',
    message:'Primera clase.\nTraer lápices.',includePush:false};
  const review=await preview(q);
  assert.equal(review.recipientCount,1);
  assert.equal(review.pendingCount,0);
  const result=await confirm(review,q);
  const {serialize,deserialize}=mongoose.mongo.BSON;
  const saved=deserialize(serialize({batches:data.notificationBatches,notices:data.notifications}));
  const batch=Batch.hydrate(saved.batches.find(b=>String(b._id)===result.batchId));
  const deliveries=saved.notices.filter(n=>String(n.notificationBatchId)===result.batchId);
  assert.equal(deliveries.length,1);
  const notice=Notice.hydrate(deliveries[0]);
  assert.equal(batch.title,q.title);
  assert.equal(batch.message,q.message);
  assert.equal(String(notice.userId),userId);
  assert.equal(notice.status,'delivered');
  assert.equal(notice.gradeVersions,undefined);
  data.assessments.push(...activities);
  assert.equal((await preview()).pendingCount,before.pendingCount);
});

test('future roster is read-only even if the current term changed after preview',async()=>{
  const {preview,confirm,data,input}=dispatchFixture();
  const requests=[input,{...input,kind:'announcement',title:'Materiales',message:'Traer hojas',includePush:false}];
  const reviews=await Promise.all(requests.map(q=>preview(q)));
  data.periods.forEach(p=>p.isCurrent=p.ordinal===1);
  for(const [index,q] of requests.entries()){
    await assert.rejects(preview(q),{status:409});
    await assert.rejects(confirm(reviews[index],q),{status:409});
  }
  assert.equal(data.notifications.length,1);
  assert.equal(data.notificationBatches.length,1);
});

import {GradesService} from '../dist/modules/grades/grades.service.js';
import {InboxService} from '../dist/modules/notifications/inbox.service.js';
import {AcademicService} from '../dist/modules/academic/academic.service.js';
import {createApp} from '../dist/main.js';

async function inboxFixture(){
  const {data,models,preview,confirm,input,events}=dispatchFixture();
  const review=await preview();
  await confirm(review);
  const userId=review.recipients[0].userId;
  const announcement={...input,userIds:[userId],kind:'announcement',includePush:false,title:'Taller',message:'Traer hojas'};
  await confirm(await preview(announcement),announcement);
  const own=data.notifications.filter(n=>n.kind && String(n.userId)===userId);
  const member=data.memberships.find(m=>String(m.userId)===userId);
  const actor={user:{_id:member.userId,active:true,session:{channel:'mobile'}},scope:{membershipId:member._id}};
  actor.user.studentCode=data.users.find(u=>String(u._id)===userId).studentCode;
  const auth={authenticate:async()=>actor};
  const db={models,transaction:fn=>fn({})};
  models.notifications.updateMany=async(filter,update,{session})=>{
    assert.ok(session);
    assert.equal(String(filter.userId),userId);
    const found=await models.notifications.find(filter);
    found.forEach(row=>Object.assign(row,update.$set));
    return {modifiedCount:found.length};
  };
  const service=new InboxService(db,auth,new AcademicService(db,auth));
  const list=(filter={},ids)=>service.list('mobile',filter,ids);
  const grades=new GradesService(db,auth,new AcademicService(db,auth));
  const open=target=>grades.list('mobile',String(target.classEnrollmentId),String(target.periodId));
  return {data,actor,own,list,events,service,open};
}

test('M13.07 · dispatch to student inbox, correct destination and historical access after transfer',async()=>{
  const {data,own,list,events,open}=await inboxFixture();
  const response=await list();
  assert.equal(response.items.length,2);
  assert.equal(response.unreadCount,2);
  assert.doesNotMatch(JSON.stringify(response),/average|score|gradeVersions|studentCode|userId|adminId|requestId|pushToken|draft|classroom/i);
  const grade=response.items.find(n=>n.kind==='grades');
  const announcement=response.items.find(n=>n.kind==='announcement');
  assert.equal(announcement.message,'Traer hojas');
  assert.ok(!('gradeTarget' in announcement));
  assert.deepEqual(grade.gradeTarget,{periodId:response.periodId,classEnrollmentId:own[0].classEnrollmentId});
  const seat=data.classEnrollments.find(s=>s._id.equals(grade.gradeTarget.classEnrollmentId));
  const group=data.classes.find(c=>c._id.equals(seat.classId));
  for(const term of group.gradingTerms)for(const category of term.categories)category.averageVisible=false;
  const published=await open(grade.gradeTarget);
  assert.ok(published.categories.some(c=>c.activities.length>0));
  assert.ok(published.categories.every(c=>!('average' in c)));
  seat.status='withdrawn';
  await assert.rejects(open(grade.gradeTarget),{status:403});
  const history=await list({periodId:String(response.periodId)},[grade.id]);
  assert.equal(history.items.length,2);
  assert.ok(history.items.every(n=>!n.gradeTarget));
  assert.equal(history.markedCount,1);
  assert.equal(events.at(-1).action,'notice.markRead');
  assert.doesNotMatch(JSON.stringify(events.at(-1)),/Traer hojas|gradeVersions|notificationIds/);
});

test('M13.07 · only selected rows, scoped counts, repeat read preserves original timestamp',async()=>{
  const {data,own,list}=await inboxFixture();
  const batch=data.notificationBatches.at(-1);
  batch.classId=data.classes.find(c=>!c._id.equals(batch.classId))._id;
  const all=await list();
  const grade=all.items.find(n=>n.kind==='grades');
  const filter={periodId:String(all.periodId),subjectId:grade.subjectId};
  const scoped=await list(filter);
  assert.deepEqual([scoped.items.length,scoped.unreadCount,scoped.periodUnreadCount],[1,1,2]);
  const ids=own.map(n=>String(n._id));
  await assert.rejects(list(filter,ids),{status:404});
  const foreign=data.notifications.find(n=>n.kind && !n.userId.equals(own[0].userId));
  await assert.rejects(list({},[grade.id,String(foreign._id)]),{status:404});
  assert.equal((await list()).unreadCount,2);
  const first=await list(filter,[grade.id]);
  assert.deepEqual([first.markedCount,first.unreadCount,first.periodUnreadCount],[1,0,1]);
  const repeat=await list(filter,[grade.id]);
  assert.equal(repeat.markedCount,0);
  assert.ok(first.items[0].readAt instanceof Date);
  assert.deepEqual(first.items[0].readAt,repeat.items[0].readAt);
  const result=await list({},ids);
  assert.deepEqual([result.markedCount,result.unreadCount],[1,0]);
  assert.equal(foreign.status,'delivered');
});

test('M13.07 · no pending or failed deliveries, wrong period, future period or web role',async()=>{
  const {own,data,list,actor}=await inboxFixture();
  const [one,two,three]=data.periods;
  assert.equal((await list({periodId:one.id})).items.length,0);
  await assert.rejects(list({periodId:one.id},[String(own[0]._id)]),{status:404});
  three.isCurrent=false;two.isCurrent=true;
  await assert.rejects(list({periodId:three.id}),{status:403});
  two.isCurrent=false;three.isCurrent=true;
  own[0].status='pending';own[1].status='failed';
  assert.equal((await list()).items.length,0);
  actor.user.session.channel='web';
  for(const role of ['owner','assistant']){
    actor.scope.systemRole=role;
    await assert.rejects(list(),{status:403});
  }
});

test('M13.07 · HTTP validation, authenticated selection and Swagger',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/notifications';
  const spec=await (await fetch(await app.getUrl()+'/api/docs.json')).json();
  assert.ok(spec.paths['/api/v1/notifications'].get);
  assert.ok(spec.paths['/api/v1/notifications/read'].post);
  assert.deepEqual(spec.components.schemas.ReadSelection.required.sort(),['notificationIds','periodId']);
  const post=body=>fetch(url+'/read',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url+'?userId='+id())).status,400);
  assert.equal((await fetch(url+'?periodId=bad')).status,400);
  const item=id(),periodId=id();
  for(const body of [{notificationIds:[item]},{periodId,notificationIds:[]},{periodId,notificationIds:[item,item]},
    {periodId,notificationIds:[item],userId:id()},{periodId,notificationIds:['bad']}])
    assert.equal((await post(body)).status,400);
  assert.equal((await post({periodId,notificationIds:[item]})).status,401);
  const {service}=await inboxFixture();
  app.get(InboxService).list=service.list.bind(service);
  const response=await fetch(url);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const inbox=await response.json();
  const read=await post({periodId:inbox.periodId,notificationIds:inbox.items.map(n=>n.id)});
  assert.equal(read.status,200);
  assert.equal((await read.json()).markedCount,2);
  assert.equal((await (await fetch(url)).json()).unreadCount,0);
});

import {DeviceService} from '../dist/modules/notifications/devices.js';
import {deliverPush,configureLabPush} from '../dist/modules/notifications/push.js';

const mobileToken='ExpoPushToken[fictitious_android]';
async function deviceFixture(){
  const fixture=dispatchFixture();
  const {db,models,data,preview}=fixture;
  const {recipients}=await preview();
  const students=recipients.map(r=>data.users.find(u=>u.id===r.userId));
  for(const user of students){
    user.session={channel:'mobile',membershipId:data.memberships.find(m=>m.userId.equals(user._id))._id,
      tokenHash:id(),expiresAt:new Date(Date.now()+60000),refreshExpiresAt:new Date(Date.now()+3600000)};
  }
  const auth={authenticate:async index=>{
    const user=students[index];
    return {user,scope:{membershipId:user.session.membershipId},tokenHash:user.session.tokenHash};
  }};
  for(const name of ['users','devices','notifications']){
    const model=models[name];
    model.exists=async q=>Boolean(await model.findOne(q));
    const updateRows=async (filter,update,options={},single=false)=>{
      const rows=await model.find(filter);
      if(!rows.length && options.upsert){
        const row={_id:filter._id};
        data[name].push(row);
        rows.push(row);
      }
      if(single)assert.ok(rows.length<=1);
      for(const row of rows){
        for(const [key,value] of Object.entries(update.$set??{})){
          if(key.startsWith('session.'))row.session[key.slice(8)]=value;
          else row[key]=value;
        }
        for(const key of Object.keys(update.$unset??{})){
          if(key.startsWith('session.'))delete row.session[key.slice(8)];
          else delete row[key];
        }
      }
      return {matchedCount:rows.length,modifiedCount:rows.length};
    };
    model.updateOne=(filter,update,options)=>updateRows(filter,update,options,true);
    model.updateMany=updateRows;
  }
  const service=new DeviceService(db,auth);
  const register=(pushToken=mobileToken,index=0,platform='android')=>service.change(index,{platform,pushEnabled:true,pushToken});
  return {...fixture,classes:fixture.service,service,students,register};
}

test('M16.07 · status follows the session, rotation and permission without exposing a token',async()=>{
  const {register,service,students,data}=await deviceFixture();
  assert.deepEqual(await service.status(0),{pushEnabled:false});
  await register();
  assert.deepEqual(await service.status(0),{platform:'android',pushEnabled:true});
  assert.deepEqual(await service.status(1),{pushEnabled:false});
  const original=data.devices.find(d=>d.active && d._id.equals(students[0].session.pushDeviceId));
  original.registeredAt=new Date(1234);
  await register();
  assert.equal(original.registeredAt.getTime(),1234);
  await register('ExpoPushToken[changed_token]');
  assert.equal(original.active,false);
  assert.equal(original.pushToken,undefined);
  await service.change(0,{platform:'android',pushEnabled:false});
  assert.deepEqual(await service.status(0),{pushEnabled:false});
  await register(mobileToken,1);
  assert.deepEqual(await service.status(1),{platform:'android',pushEnabled:true});
  assert.deepEqual(await service.status(0),{pushEnabled:false});
  students[1].session.channel='web';
  await assert.rejects(service.status(1),{status:403});
});

test('M13.08 · register, refresh, revoke permission, switch accounts and remove without exposing tokens',async()=>{
  const {register,service,students,data,events}=await deviceFixture();
  assert.deepEqual(await register(),{platform:'android',pushEnabled:true});
  await register();
  const current=()=>data.devices.filter(d=>d.active && d.pushEnabled);
  assert.equal(current().length,1);
  await assert.rejects(register(mobileToken,1),{status:409});
  const original=current()[0];
  await register('ExponentPushToken[fictitious_ios]',0,'ios');
  assert.equal(original.active,false);
  assert.equal(original.pushToken,undefined);
  assert.equal(current().length,1);
  assert.equal(current()[0].platform,'ios');
  await service.change(0,{pushEnabled:false,platform:'ios'});
  assert.equal(current().length,0);
  assert.equal(students[0].session.pushDeviceId,undefined);
  await register(mobileToken,1);
  await service.change(0);
  assert.equal(current().length,1);
  await service.change(1);
  await service.change(1);
  assert.equal(current().length,0);
  assert.doesNotMatch(JSON.stringify(events),/PushToken|fictitious/);
  students[0].session.channel='web';
  await assert.rejects(register(),{status:403});
});

test('M16.06 · one generic push for a verified grade, no duplicate on replay',async()=>{
  const {register,preview,confirm,input,data,models,students}=await deviceFixture();
  await register();
  const [target,other]=students;
  const sent=[];
  models.users.db={host:'127.0.0.1',port:27616,name:'notika_m16_local'};
  configureLabPush(models,{userId:target.id,deviceId:String(target.session.pushDeviceId),gradePilot:true,
    available:()=>true,send:async message=>{sent.push(message);return 'accepted';}});
  await assert.rejects(preview({...input,userIds:[target.id,other.id]}));
  const q={...input,userIds:[target.id]};
  const review=await preview(q);
  assert.equal(sent.length,0);
  await confirm(review,q);
  assert.equal((await confirm(review,q)).replayed,true);
  const row=data.notifications.at(-1);
  assert.equal(row.kind,'grades');
  assert.ok(row.gradeVersions.length);
  assert.deepEqual(sent,[linkedAlert(mobileToken,String(row._id),String(data.notificationBatches.at(-1).periodId))]);
});

test('M16.03 · isolated announcement uses only the reviewed Android session once',async()=>{
  const {register,preview,confirm,input,data,models,students}=await deviceFixture();
  await register();
  const [target,other]=students;
  const sent=[];
  const channel={userId:target.id,deviceId:String(target.session.pushDeviceId),
    available:()=>!sent.length,send:async payload=>{sent.push(payload);return 'accepted';}};
  models.users.db={host:'127.0.0.1',port:27616,name:'notika_dev'};
  assert.throws(()=>configureLabPush(models,channel));
  models.users.db.name='notika_m16_local';
  configureLabPush(models,channel);
  const q={...input,kind:'announcement',title:'Título privado',message:'Texto privado',userIds:[target.id]};
  await assert.rejects(preview({...q,userIds:[other.id]}));
  await assert.rejects(preview({...q,userIds:[target.id,other.id]}));
  await assert.rejects(preview({...input,userIds:[target.id]}));
  const review=await preview(q);
  assert.equal(sent.length,0);
  await confirm(review,q);
  assert.equal(data.notifications.at(-1).pushStatus,'accepted');
  assert.equal(data.notifications.at(-1).status,'delivered');
  assert.equal((await confirm(review,q)).replayed,true);
  await assert.rejects(preview(q));
  assert.deepEqual(sent,[linkedAlert(mobileToken,String(data.notifications.at(-1)._id),String(data.notificationBatches.at(-1).periodId))]);
});

test('M13.08 · confirmed delivery simulates once, inactive and unregistered devices are skipped',async()=>{
  const {register,preview,confirm,data,models,students}=await deviceFixture();
  await register();
  await register('ExpoPushToken[second]',1,'ios');
  data.devices.find(d=>d._id.equals(students[1].session.pushDeviceId)).active=false;
  const review=await preview();
  const result=await confirm(review);
  const deliveries=data.notifications.filter(n=>String(n.notificationBatchId)===result.batchId);
  assert.deepEqual(deliveries.map(n=>n.pushStatus).sort(),['simulated','skipped']);
  assert.equal((await confirm(review)).replayed,true);
  await deliverPush(models,result.batchId,()=>assert.fail());
  assert.ok(deliveries.every(n=>n.status==='delivered'));
});

test('M16.07 · a pending alert never follows the device to another account',async()=>{
  const {register,preview,confirm,input,data,models,students,service}=await deviceFixture();
  await register();
  const q={...input,userIds:[students[0].id]};
  const result=await confirm(await preview(q),q);
  const row=data.notifications.at(-1);
  row.pushStatus='pending';
  await service.change(0);
  await register(mobileToken,1);
  let calls=0;
  await deliverPush(models,result.batchId,async()=>{calls++;return 'accepted';});
  assert.equal(calls,0);
  assert.equal(row.pushStatus,'skipped');
  assert.equal(row.status,'delivered');
  assert.equal(String(row.userId),students[0].id);
});

test('M13.08 · transport failure or obsolete token preserves inbox and hides sensitive text',async()=>{
  for(const outcome of ['failed','unregistered','disabled','logout','expired','missing']){
    const {register,preview,confirm,input,data,models,students}=await deviceFixture();
    await register();
    const user=students[0];
    const device=data.devices.find(d=>d._id.equals(user.session.pushDeviceId));
    const q={...input,kind:'announcement',title:'Taller',message:'Mensaje privado',userIds:[user.id]};
    const result=await confirm(await preview(q),q);
    const row=data.notifications.at(-1);
    assert.equal(row.pushStatus,'simulated');
    // Exercise the transport adapter with an isolated pending delivery.
    row.pushStatus='pending';
    if(outcome==='disabled')device.pushEnabled=false;
    if(outcome==='logout')delete user.session;
    if(outcome==='expired')user.session.refreshExpiresAt=new Date(0);
    if(outcome==='missing')delete device.pushToken;
    const payloads=[];
    await deliverPush(models,result.batchId,async payload=>{
      payloads.push(payload);
      if(outcome==='failed')throw new Error(mobileToken);
      return 'DeviceNotRegistered';
    });
    const attempted=['failed','unregistered'].includes(outcome);
    assert.equal(payloads.length,attempted?1:0);
    if(attempted)assert.deepEqual(payloads[0],{to:mobileToken,title:'Notika',body:'Tienes un nuevo mensaje. Abre Notika para consultarlo.'});
    assert.equal(row.status,'delivered');
    assert.equal(row.pushStatus,attempted?outcome:'skipped');
    assert.doesNotMatch(JSON.stringify(row),/fictitious|PushToken/);
    if(outcome==='unregistered')assert.equal(device.active,false);
  }
});

test('M13.08 · device API denies invalid payloads, other identities and anonymous requests',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/devices/current';
  const put=body=>fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const base={platform:'android',pushEnabled:true,pushToken:mobileToken};
  for(const patch of [{platform:'other'},{userId:id()},{pushEnabled:'true'},{pushToken:'bad'}])
    assert.equal((await put({...base,...patch})).status,400);
  assert.equal((await put(base)).status,401);
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url,{method:'DELETE'})).status,401);
  const {service}=await deviceFixture();
  app.get(DeviceService).change=(_,input)=>service.change(0,input);
  assert.equal((await put({platform:'ios',pushEnabled:true})).status,400);
  assert.equal((await put({...base,pushEnabled:false})).status,400);
  const response=await put(base);
  assert.deepEqual(await response.json(),{platform:'android',pushEnabled:true});
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await (await fetch(url,{method:'DELETE'})).json(),{pushEnabled:false});
});

import {AuthService} from '../dist/modules/auth/auth.service.js';

test('M13.08 · mobile logout clears the token and leaves the other account registered',async()=>{
  const {register,students,data,db}=await deviceFixture();
  await register();
  await register('ExpoPushToken[another_device]',1);
  db.models.users.db={readyState:1};
  const auth=new AuthService(db);
  const user=students[0];
  auth.authenticate=async()=>({user,tokenHash:user.session.tokenHash});
  await auth.logout('mobile');
  assert.equal(user.session,undefined);
  assert.ok(data.devices.filter(d=>d.userId.equals(user._id)).every(d=>!d.active && !d.pushToken));
  assert.ok(data.devices.some(d=>d.userId.equals(students[1]._id) && d.active && d.pushEnabled));
});

async function historyFixture(kind='grades'){
  const f=await deviceFixture();
  await f.register();
  const q=kind==='grades'?f.input:{...f.input,kind,title:'Clase',message:'Traer hojas'};
  const p=await f.preview(q);
  const result=await f.confirm(p,q);
  const rows=f.data.notifications.filter(n=>String(n.notificationBatchId)===result.batchId);
  const row=rows.find(n=>n.pushStatus==='simulated');
  const query={kind,courseId:String(row.courseId)};
  const history=(filter=query,path=f.path)=>f.classes.noticeHistory('cookie',path,filter);
  const retry=(stamp,extra={})=>f.classes.retryNotice('cookie',f.path,{...query,stamp,batchId:result.batchId,confirmed:true,...extra});
  return {...f,history,retry,query,result,row,rows};
}

test('M16.07 · provider failure retries only the failed alert, never the inbox or a successful push',async()=>{
  const {register,models,students,preview,confirm,input,classes,path,data}=await deviceFixture();
  await register();
  const [student]=students;
  const calls=[];
  models.users.db={host:'127.0.0.1',port:27616,name:'notika_m16_local'};
  configureLabPush(models,{userId:student.id,deviceId:String(student.session.pushDeviceId),
    gradePilot:true,available:()=>true,send:async alert=>{
      calls.push(alert);
      return calls.length===1?'failed':'accepted';
    }});
  const q={...input,userIds:[student.id]};
  const result=await confirm(await preview(q),q);
  const row=data.notifications.at(-1);
  const count=data.notifications.length;
  const delivered=row.deliveredAt;
  assert.equal(row.status,'delivered');
  assert.equal(row.pushStatus,'failed');
  const scope={kind:'grades',courseId:String(row.courseId)};
  const history=async()=> (await classes.noticeHistory('cookie',path,scope)).history.find(b=>b.batchId===result.batchId);
  const {stamp}=await history();
  const retry=()=>classes.retryNotice('cookie',path,{...scope,stamp,batchId:result.batchId,confirmed:true});
  const repaired=await retry();
  assert.deepEqual([repaired.inboxCount,repaired.pushCount],[0,1]);
  assert.equal(row.pushStatus,'accepted');
  assert.equal(row.deliveredAt,delivered);
  assert.equal(data.notifications.length,count);
  await assert.rejects(retry(),{status:409});
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);
});

test('M13.09 · scoped history separates readership and delivery without exposing credentials or grades',async()=>{
  const {row,rows,query,history,path,auth,events}=await historyFixture();
  row.status='read';row.readAt=new Date();
  const listing=await history();
  assert.equal(listing.history.length,1);
  const [batch]=listing.history;
  assert.equal(batch.recipients.length,rows.filter(n=>String(n.courseId)===query.courseId).length);
  const recipient=batch.recipients.find(r=>r.id===String(row._id));
  assert.ok(recipient.displayName && recipient.studentCode);
  assert.equal(recipient.push,'simulated');
  assert.equal(recipient.inbox,'read');
  assert.ok(recipient.deliveredAt && recipient.readAt);
  assert.equal(batch.stamp,undefined);
  assert.doesNotMatch(JSON.stringify(listing),/userId|adminId|requestId|gradeVersions|score|token|confirmationHash|enrollmentId/i);
  assert.equal((await history({...query,kind:'announcement'})).history.length,0);
  assert.equal((await history(query,{...path,ordinal:'2'})).history.length,0);
  await assert.rejects(history({...query,courseId:id()}),{status:404});
  await assert.rejects(history(query,{...path,id:id()}),{status:404});
  auth.authenticate=async()=>({user:{_id:id(),session:{channel:'web'}},scope:{systemRole:'assistant'}});
  await assert.rejects(history(),{status:403});
  assert.equal(events.at(-1).status,'denied');
});

test('M13.09 · failed mobile channel retries once without duplicating or changing the inbox',async()=>{
  const {row,rows,data,history,retry,events}=await historyFixture();
  const before=JSON.stringify(rows.filter(r=>r!==row));
  const count=data.notifications.length, delivered=row.deliveredAt;
  row.pushStatus='failed';
  const [batch]=(await history()).history;
  assert.ok(batch.stamp);
  assert.ok(batch.recipients.some(n=>n.retryPush && !n.retryInbox));
  await assert.rejects(retry(batch.stamp,{confirmed:false}),{status:409});
  await assert.rejects(retry(batch.stamp,{batchId:id()}),{status:404});
  const result=await retry(batch.stamp);
  assert.equal(result.pushCount,1);
  assert.equal(result.inboxCount,0);
  assert.equal(row.pushStatus,'simulated');
  assert.equal(row.deliveredAt,delivered);
  assert.equal(events.at(-1).action,'notice.retry');
  assert.equal(data.notifications.length,count);
  assert.equal(JSON.stringify(rows.filter(r=>r!==row)),before);
  await assert.rejects(retry(batch.stamp),{status:409});
  assert.equal((await history()).history[0].stamp,undefined);
});

test('M13.09 · repair the original failed inbox row only and reject duplicate requests',async()=>{
  for(const kind of ['announcement','grades']){
    const {row,rows,history,retry,data}=await historyFixture(kind);
    const before=data.notifications.length;
    row.status='failed';delete row.deliveredAt;
    const [batch]=(await history()).history;
    assert.ok(batch.recipients.some(r=>r.retryInbox && !r.retryPush));
    const result=await retry(batch.stamp);
    assert.equal(result.inboxCount,1);
    assert.equal(result.pushCount,0);
    assert.equal(row.status,'delivered');
    assert.ok(row.deliveredAt);
    assert.ok(rows.every(r=>r.status==='delivered'));
    assert.equal(data.notifications.length,before);
    await assert.rejects(retry(batch.stamp),{status:409});
  }
});

test('M13.09 · transfer, read, changed grade and loss of permission invalidate retries',async()=>{
  for(const scenario of ['transfer','read','grade','role','period','processing']){
    const {row,data,history,retry,auth}=await historyFixture();
    row.pushStatus='failed';
    const [batch]=(await history()).history;
    assert.ok(batch.stamp);
    if(scenario==='transfer')data.classEnrollments.find(c=>c._id.equals(row.classEnrollmentId)).status='withdrawn';
    if(scenario==='read'){row.status='read';row.readAt=new Date();}
    if(scenario==='grade')data.grades.find(g=>g._id.equals(row.gradeVersions[0].gradeId)).assignmentStatus='excluded';
    if(scenario==='role')auth.authenticate=async()=>({user:{_id:id(),session:{channel:'web'}},scope:{systemRole:'assistant'}});
    if(scenario==='period')data.periods.forEach(p=>p.isCurrent=p.ordinal===1);
    if(scenario==='processing')row.pushStatus='processing';
    await assert.rejects(retry(batch.stamp),{status:scenario==='role'?403:409});
    assert.equal(row.retriedAt,undefined);
  }
});

test('M13.09 · two concurrent retry requests and a lost response consume the failed channel once',async()=>{
  const {row,models,data,events,history,retry}=await historyFixture();
  row.pushStatus='failed';
  const [batch]=(await history()).history;
  const count=data.notifications.length;
  const update=models.notifications.updateOne;
  let claimed=0;
  models.notifications.updateOne=async(...args)=>{
    const result=await update(...args);
    if(args[1].$set.pushStatus==='processing')claimed+=result.modifiedCount;
    return result;
  };
  const results=await Promise.allSettled([retry(batch.stamp),retry(batch.stamp)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  // Discard the successful response. A repeated POST must not schedule the channel again.
  await assert.rejects(retry(batch.stamp),{status:409});
  assert.equal(claimed,1);
  assert.equal(data.notifications.length,count);
  assert.equal(events.filter(e=>e.action==='notice.retry' && e.status==='success').length,1);
  assert.equal((await history()).history[0].stamp,undefined);
});

test('M13.09 · history routes validate the full scope and require explicit confirmation over HTTP',async t=>{
  const app=await createApp();
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const {query,path,classes,row}=await historyFixture('announcement');
  row.pushStatus='failed';
  const base=await app.getUrl()+'/api/v1/institutions/'+path.id+'/years/'+path.year+
    '/classes/'+path.classId+'/gradebook/'+path.ordinal+'/notice-';
  const url=base+'history?'+new URLSearchParams(query);
  const post=body=>fetch(base+'retry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url+'&userId='+id())).status,400);
  assert.equal((await fetch(base+'history?kind=announcement')).status,400);
  const service=app.get(ClassesService);
  service.noticeHistory=classes.noticeHistory.bind(classes);
  service.retryNotice=classes.retryNotice.bind(classes);
  const listing=await fetch(url);
  assert.equal(listing.headers.get('cache-control'),'no-store');
  const {history:[{batchId,stamp}]}=await listing.json();
  const body={...query,batchId,stamp,confirmed:true};
  assert.equal((await post({...body,confirmed:false})).status,400);
  assert.equal((await post({...body,includePush:true})).status,400);
  assert.equal((await post(body)).status,200);
  assert.equal((await post(body)).status,409);
  assert.equal(row.pushStatus,'simulated');
});

import {createHash,randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {DatabaseService} from '../dist/database/database.service.js';

test('M13.10 · web clients, student API, isolation and audit for both kinds of message',async t=>{
  const modules=new URL('../../frontend-web-notika/src/modules/',import.meta.url);
  if(!existsSync(modules))return t.skip('Requires the Notika web workspace');
  const {noticeUrl,prepareNotice,loadHistory}=await import(new URL('evaluation/noticeClient.ts',modules));
  const {institutionPath}=await import(new URL('institutions/path.ts',modules));
  const {db,models,data,path,students,events}=await deviceFixture();
  models.users.db={readyState:1};
  models.institutions.exists=async filter=>!!await models.institutions.findOne(filter);
  const app=await createApp();
  t.after(()=>app.close());
  Object.assign(app.get(DatabaseService),db);
  await app.listen(0,'127.0.0.1');
  const api=await app.getUrl()+'/api/v1';
  function issue(user){
    const token=user.id+'.'+randomBytes(32).toString('hex');
    const web=!!user.systemRole;
    user.session={...user.session,channel:web?'web':'mobile',transport:web?'cookie':'bearer',
      systemRole:user.systemRole,tokenHash:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+60000)};
    return token;
  }
  function webAccount(systemRole){
    const _id=new mongoose.Types.ObjectId();
    const user={_id,id:String(_id),systemRole,active:true};
    data.users.push(user);
    return user;
  }
  const admin=webAccount('owner'),assistant=webAccount('assistant');
  const ownerToken=issue(admin),assistantToken=issue(assistant);
  const [student,other]=students.map(issue);
  const raw=globalThis.fetch;
  const web=(route,token=ownerToken,init={})=>raw(api+route,{...init,headers:{...init.headers,
    Cookie:'notika_web='+token,'X-Notika-Client':'web'}});
  const mobile=(token,body)=>raw(api+'/notifications'+(body?'/read':''),{
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  // Replace only the Next.js cookie bridge. Keep the web path allowlist and actual Nest HTTP handlers.
  t.mock.method(globalThis,'fetch',(url,init={})=>{
    const route=institutionPath(init.method??'GET',new URL(url,'http://localhost').searchParams);
    assert.ok(route);
    return web(route,ownerToken,init);
  });
  const classId=path.classId;
  const seat=data.classEnrollments.find(s=>String(s.studentMembershipId)===String(students[0].session.membershipId));
  const courseId=String(data.enrollments.find(e=>e._id.equals(seat.enrollmentId)).courseId);
  const scope={id:path.id,year:path.year,ordinal:Number(path.ordinal),courseId,subjectId:String(data.classes[0].subjectId)};
  const userId=students[0].id;
  const base='/institutions/'+path.id+'/years/'+path.year+'/classes/'+classId+'/gradebook/3/';
  const route=base+'notice-recipients?kind=grades&courseId='+courseId;
  assert.equal((await web(route,assistantToken)).status,403);
  assert.equal((await web(route.replace(path.id,id()))).status,404);
  assert.equal((await web('/notifications',assistantToken)).status,403);
  assert.equal((await web('/devices/current',assistantToken,{method:'DELETE'})).status,403);
  for(const kind of ['announcement','grades']){
    const url=noticeUrl(scope,classId,kind==='grades'?'notice-recipients':'announcement-recipients');
    const response=await fetch(url);
    assert.equal(response.status,200);
    const roster=await response.json();
    assert.ok(roster.recipients.some(r=>r.userId===userId));
    const draft=kind==='announcement'?{title:'Taller ficticio',message:'Traer láminas'}:undefined;
    const review=await prepareNotice(scope,classId,'',[userId],draft);
    assert.equal(review.preview.recipientCount,1);
    assert.equal(await review.confirm(),1);
    assert.equal(await review.confirm(),1);
    const batches=await loadHistory({scope,classId,kind},new AbortController().signal);
    assert.equal(batches.length,1);
    assert.equal(batches[0].recipients[0].inbox,'delivered');
  }
  const inbox=await (await mobile(student)).json();
  assert.equal(inbox.unreadCount,2);
  assert.equal(inbox.items.filter(n=>n.gradeTarget).length,1);
  assert.equal((await (await mobile(other)).json()).items.length,0);
  const selection={periodId:inbox.periodId,notificationIds:inbox.items.map(i=>i.id)};
  assert.equal((await mobile(other,selection)).status,404);
  assert.equal((await (await mobile(student,selection)).json()).markedCount,2);
  for(const kind of ['announcement','grades']){
    const [batch]=await loadHistory({scope,classId,kind},new AbortController().signal);
    assert.equal(batch.recipients[0].inbox,'read');
    assert.ok(batch.recipients[0].readAt);
  }
  const late=await prepareNotice(scope,classId,'',[userId],{title:'Cambio',message:'Clase suspendida'});
  seat.status='withdrawn';
  await assert.rejects(late.confirm,{name:'Error'});
  assert.equal((await (await mobile(student)).json()).items.some(n=>n.gradeTarget),false);
  delete admin.session;
  delete students[0].session;
  assert.equal((await web(route)).status,401);
  assert.equal((await mobile(student)).status,401);
  assert.equal(events.filter(e=>e.action==='notice.confirm' && e.status==='success').length,2);
  for(const action of ['notice.recipients','notice.inbox','notice.markRead','device.remove'])
    assert.ok(events.some(e=>e.action===action && e.status==='denied'),action);
  assert.doesNotMatch(JSON.stringify(events),/token|password|credential|Traer láminas|Cambio|studentCode|requestId|gradeVersions|stamp|Bearer|Cookie/i);
});

test('M13.10 · losing a live session during review denies the operation and logs no secret',async()=>{
  const {UnauthorizedException}=await import('@nestjs/common');
  const f=dispatchFixture();
  const p=await f.preview();
  const login=f.auth.authenticate;
  let count=0;
  f.auth.authenticate=async()=>{if(++count>1)throw new UnauthorizedException();return login();};
  await assert.rejects(f.confirm(p),{status:401});
  assert.equal(f.events.at(-1).status,'denied');
  assert.equal(f.data.notificationBatches.length,1);
  const {service,own,events}=await inboxFixture();
  const authenticate=service.auth.authenticate;
  count=0;
  service.auth.authenticate=async()=>{if(++count>1)throw new UnauthorizedException();return authenticate();};
  await assert.rejects(service.list('mobile',{},[String(own[0]._id)]),{status:401});
  assert.equal(events.at(-1).status,'denied');
  assert.equal(own[0].status,'delivered');
});
