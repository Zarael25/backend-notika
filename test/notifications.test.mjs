import test from 'node:test';
import assert from 'node:assert/strict';
import {noticeTargets,noticeChannels,checkNotice,gradeNotice,inboxAccess,canReviewDispatches,retryNotice} from '../dist/modules/notifications/notice-rules.js';

const selection={kind:'grades',classId:'design',courseIds:['A'],selectedUsers:['student','other']};
const publication={activityId:'P1',gradeId:'one',version:1,assigned:true,verified:true,notified:false};
const person={userId:'student',enrollmentId:'seat',courseId:'A',classId:'design',
  activeAccount:true,enrolled:true,publications:[publication]};
const targets=noticeTargets(selection,[person]);
const plan={kind:'grades',classId:'design',periodId:'third',subject:'Diseño Gráfico',...gradeNotice('Diseño Gráfico'),includePush:false,targets};
const owner={role:'owner',active:true,channel:'web'};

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
