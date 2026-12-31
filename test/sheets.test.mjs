import {test} from 'node:test';
import assert from 'node:assert/strict';
import {headerPlan,studentCodeAction,syncControl} from '../dist/modules/sheets/sync-rules.js';

const current={gradeId:'grade',revision:2,mappingId:'map',mappingVersion:1,studentCode:'EST-000123',cell:'M7',score:20};
const attempt={sent:current,read:current,status:'verified'};
const context={current,approved:current,published:10,maximum:40,enrolled:true,assigned:true,conflict:false,
  targetValid:true,decision:'approved',ownerConfirmed:true,attempt};
const check=patch=>syncControl({...context,...patch});

test('M11.01 - SIGLA is course-wide, grades require specialty enrollment',()=>{
  const code=current.studentCode;
  assert.equal(studentCodeAction(true,true,code,''),'propose');
  assert.equal(studentCodeAction(true,true,code,code),'keep');
  assert.equal(studentCodeAction(true,false,code,''),'review');
  assert.equal(studentCodeAction(true,true,code,'EST-000124'),'review');
  assert.equal(studentCodeAction(false,true,code,''),'skip');
  for(const patch of [{enrolled:false},{assigned:false}])assert.deepEqual(check(patch),{state:'excluded',visible:10});
});
test('M11.01 - fixed numbering, no date write without a deadline',()=>{
  for(const [category,columns] of [['practice','MNOPQRS'],['exam','GHIJK']]){
    for(const [i,col] of [...columns].entries()){
      const h=headerPlan(category,i+1,'Logo','2026-09-10');
      assert.equal(h.date.cell,col+'4');
      assert.equal(h.title.cell,col+'5');
      assert.equal(h.title.value,(category==='practice'?'P':'E')+(i+1)+' Logo');
    }
    for(const n of [0,1.5,columns.length+1])assert.equal(headerPlan(category,n,'Logo',null),null);
  }
  const h=headerPlan('practice',3,'Logo',null);
  assert.equal(h.column,'O');assert.equal(h.date,null);assert.ok(h.warnMissingDate);
});
test('M11.01 - first publication and recovery require matching readback',()=>{
  for(const published of [null,10]){
    for(const status of ['started','written','unknown','failed','mismatch']){
      assert.equal(check({published,attempt:{sent:current,status}}).visible,published);
    }
    assert.equal(check({published,attempt:undefined}).visible,published);
    assert.equal(check({published,attempt:{...attempt,read:undefined}}).visible,published);
    assert.deepEqual(check({published}),{state:'verified',visible:20});
  }
});
test('M11.01 - rejection, no response and revoked authorization preserve published state',()=>{
  for(const published of [null,10])for(const patch of [{decision:'rejected'},{decision:'pending'},{decision:'superseded'},
    {ownerConfirmed:false},{approved:undefined},{conflict:true},{targetValid:false},{maximum:19}])
    assert.equal(check({...patch,published}).visible,published);
});
test('M11.01 - stale approval, wrong target and mismatched verification never publish',()=>{
  for(const change of [{gradeId:'other'},{revision:1},{mappingId:'other'},{mappingVersion:2},{studentCode:'EST-000124'},{cell:'M8'},{score:25}]){
    const other={...current,...change};
    for(const patch of [{approved:other},{attempt:{...attempt,sent:other}},{attempt:{...attempt,read:other}}])
      assert.equal(check(patch).visible,10);
  }
});
test('M11.01 - protect headers, formulas, other dimensions and invalid scores',()=>{
  for(const patch of [...['B7','D7','F7','L7','T7','U7','V7','M5','G4'].map(cell=>({cell})),{score:0},{score:41},{score:NaN}]){
    const c={...current,...patch};
    assert.equal(check({current:c,approved:c,attempt:{sent:c,read:c,status:'verified'}}).state,'review');
  }
});

import {inspectSheet,spreadsheetId,sheetsScope} from '../dist/modules/sheets/connection.js';
import {ClassroomService} from '../dist/modules/classroom/classroom.js';
test('M11.02 - only header reads, no raw content returned, distinguish permissions',async t=>{
  const id='A'.repeat(40);
  assert.equal(spreadsheetId('https://docs.google.com/spreadsheets/d/'+id+'/edit?gid=1'),id);
  assert.equal(spreadsheetId('https://example.org/spreadsheets/d/'+id+'/edit'),undefined);
  let status=200;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(decodeURIComponent(url),'https://sheets.googleapis.com/v4/spreadsheets/'+id+"/values/'3A-D'!A3:V5");
    assert.equal(options.redirect,'error');
    return Response.json({range:'A3:V5',values:[['private','SIGLA','Nombre','','','','SABER','','','','','','HACER']]},{status});
  });
  const read=()=>inspectSheet('token',id,'3A-D');
  assert.deepEqual(await read(),{status:'read',template:true});
  for(const [code,result] of [[403,'forbidden'],[404,'notFound'],[401,'expired'],[400,'badTab']]){
    status=code;assert.equal((await read()).status,result);
  }
});
test('M11.02 - OAuth upgrade preserves prior connection until verified, supports reconnection',async t=>{
  const original=process.env;
  t.after(()=>{process.env=original});
  const scopes=['courses','rosters','coursework.students','topics'].map(n=>'https://www.googleapis.com/auth/classroom.'+n+'.readonly').join(' ');
  process.env={...original,GOOGLE_CLIENT_ID:'sample',GOOGLE_CLIENT_SECRET:'sample',GOOGLE_TOKEN_KEY:'a'.repeat(64),
    GOOGLE_TEACHER_EMAIL:'teacher@example.org',GOOGLE_CLASSROOM_SCOPES:scopes,GOOGLE_REDIRECT_URI:'http://127.0.0.1:4000/api/v1/classroom/oauth/callback'};
  let role='assistant',saved='old',scope=scopes;
  const service=new ClassroomService({authenticate:async()=>({scope:{systemRole:role},user:{session:{channel:'web'}},tokenHash:'session'})});
  service.store={read:async()=>saved,save:async v=>{saved=v}};
  service.google={tokens:async()=>({access_token:'test',refresh_token:'new',scope,expires_in:3600}),teacher:async()=>'verified'};
  const run=(a,ticket)=>service.run('Cookie sample',a,ticket);
  await assert.rejects(run('startSheets'),{status:403});
  await assert.rejects(run('checkSheet'),{status:403});
  role='owner';
  const connect=async()=>{
    const url=new URL((await run('startSheets')).url);
    assert.equal(url.searchParams.get('scope'),'openid email '+scopes+' '+sheetsScope);
    return run('finish',service.callback(url.searchParams.get('state'),'code'));
  };
  assert.equal((await connect()).status,'missingSheets');assert.equal(saved,'old');
  scope+=' '+sheetsScope;
  assert.equal((await connect()).sheets,true);assert.equal(saved,'new');
  assert.equal((await connect()).status,'connected');
  assert.equal((await run('status')).sheets,true);
});

import {inspectDestination,checkedChoices} from '../dist/modules/sheets/destinations.js';
import {loadWorkbook} from '../dist/modules/sheets/workbook.js';
test('M11.03 · verify course, specialty, term and template before linking',()=>{
  const c={grade:3,section:'A'};
  const headers=[['3er Trimestre'],['Curso: Tercero A'],[, 'SIGLA','Nombre',,,,'Saber',,,,,,'Hacer'],[]];
  headers[3][11]='PROMEDIO SABER';headers[3][19]='PROMEDIO HACER';
  const check=(title,term=3)=>inspectDestination({title,headers},c,'Diseño Gráfico',term);
  assert.equal(check('3A-D'),'');assert.equal(check('3B-D'),'course');
  assert.equal(check('3A-S'),'subject');assert.equal(check('3A-D',2),'term');
  headers[2][1]='';assert.equal(check('3A-D'),'template');
});
test('M11.03 · each parallel needs its own compatible destination',()=>{
  const courses=[{id:'A'},{id:'B'}];
  const choices=courses.map(({id},tabId)=>({courseId:id,tabId}));
  const options=choices.map(x=>({...x,tabs:[{tabId:x.tabId,title:x.courseId,issue:''}]}));
  const check=()=>checkedChoices(courses,choices,options);
  assert.deepEqual(check().map(l=>l.tabTitle),['A','B']);
  options[0].tabs[0].issue='occupied';assert.throws(check);
  choices[1].tabId=0;assert.throws(check);choices.pop();assert.throws(check);
});
test('M11.03 · read visible headers only',async t=>{
  const spreadsheetId='a'.repeat(30);
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(init.method??'GET','GET');
    const q=new URL(url).searchParams;
    if(q.has('fields'))return Response.json({spreadsheetId,properties:{title:'Test'},sheets:[false,true].map((hidden,sheetId)=>({properties:{hidden,sheetId,sheetType:'GRID',title:'3A-D'}}))});
    assert.deepEqual(q.getAll('ranges'),["'3A-D'!A1:V4"]);
    return Response.json({spreadsheetId,valueRanges:[{}]});
  });
  assert.equal((await loadWorkbook('test',spreadsheetId)).tabs.length,1);
});

import {planBatch} from '../dist/modules/sheets/batch.js';
test('M11.03 · batch preserves saved destinations and skips invalid, duplicate and unmatched tabs',()=>{
  const courses=['A','B','C'].map(section=>({id:section,section,grade:3,shift:'morning'}));
  const groups=[{id:'g',subject:'Diseño Gráfico',subjectId:'d',courseIds:['A','B','C']}];
  const saved=[{classId:'g',courseId:'A',subjectId:'d',tabId:0,tabTitle:'3A-D'}];
  const tabs=['A','B','C','D'].map((section,tabId)=>{
    const headers=[[section==='C'?'2do Trimestre':'3er Trimestre'],['Tercero '+section],[],[]];
    Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
    Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
    return {title:'3'+section+'-D',tabId,headers};
  });
  const plan=()=>planBatch({tabs},3,groups,courses,saved);
  assert.deepEqual(plan().map(r=>r.status),['linked','pending','term','unmatched']);
  assert.deepEqual(plan().filter(r=>r.link).map(r=>r.link.courseId),['B']);
  saved.push({...saved[0],tabId:1,classId:'another'});
  assert.equal(plan()[1].status,'occupied');
  saved.pop();groups.push({...groups[0],id:'other',courseIds:['B']});
  assert.equal(plan().filter(r=>r.status==='ambiguous').length,2);
  assert.ok(plan().every(r=>!r.link));
  groups.pop();saved.push({...plan()[1].link});
  assert.ok(plan().every(r=>!r.link));
});

import {batchDestinations} from '../dist/modules/sheets/batch.js';
test('M11.03 · batch revalidates before adding multiple classes and a retry cannot duplicate them',async()=>{
  const periods=[1,2,3].map(ordinal=>({_id:String(ordinal),academicYear:2026,ordinal,isCurrent:ordinal===3}));
  const p=periods[2];
  const courses=['A','B','C'].map(section=>({id:section,grade:3,section,shift:'morning'}));
  const groups=courses.map(c=>({id:'g'+c.id,subjectId:'d',revision:1,courseIds:[c.id]}));
  const subject={id:'d',name:'Diseño Gráfico'};
  const query=value=>({session:async()=>value,sort:()=>query(value)});
  const m={
    institutions:{findOne:()=>query({settings:{activeAcademicYear:2026}})},
    subjects:{find:()=>query([subject]),findOne:()=>query(subject)},
    courses:{find:q=>query(courses.filter(c=>!q._id || q._id.$in.includes(c.id)))},
    classes:{find:()=>query(groups),findOne:()=>query(groups[0]),updateOne:async q=>{
      groups.find(g=>g.id===q._id).revision++;return {matchedCount:1};
    }},
    periods:{find:()=>query(periods),findOne:()=>query(p),exists:()=>query(false),updateOne:async(q,u)=>{
      Object.assign(p,u.$set);p.sheetRevision=(p.sheetRevision??0)+1;return {matchedCount:1};
    }}
  };
  const file={id:'test',name:'Test',tabs:courses.map(({section},tabId)=>{
    const headers=[['3er Trimestre'],['Tercero '+section],[],[]];
    Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
    Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
    return {title:'3'+section+'-D',tabId,headers};
  })};
  p.sheetFileId=file.id;p.sheetRevision=1;
  p.sheetDestinations=[{classId:'gA',courseId:'A',subjectId:'d',tabId:0,tabTitle:'3A-D'}];
  const input={choices:[],revision:1,classRevision:1,all:true,confirmed:false};
  const run=()=>batchDestinations(m,{}, {id:'s',year:'2026',ordinal:'3',classId:'gA'},input,file);
  input.stamp=(await run()).view.batch.stamp;input.confirmed=true;
  file.tabs[1].headers[2][1]='#VALUE!';
  await assert.rejects(run);assert.equal(p.sheetDestinations.length,1);
  file.tabs[1].headers[2][1]='SIGLA';
  const result=await run();
  assert.equal(result.view.added,2);
  assert.deepEqual(result.affected.map(g=>g.id),['gB','gC']);
  assert.deepEqual(p.sheetDestinations.map(l=>l.courseId),['A','B','C']);
  await assert.rejects(run);assert.equal(p.sheetDestinations.length,3);
});

import {codePlan,verifyCodes,writeCodes} from '../dist/modules/sheets/codes.js';
test('M11.04 · whole parallel, homonyms, formulas, conflicts, changed order and verification',async t=>{
  const names=['Ríos Ana','Paz Luz','Paz Luz','Peña Lea','Sol Raúl','Roca Eva','Luna Juan','Rico Joel'];
  const students=names.map((displayName,i)=>({displayName,studentCode:'EST-'+i,single:i===0,enrolled:false}));
  const scope={courses:[{id:'c',grade:3,section:'A'}],targets:[{tabId:0,tabTitle:'3A-D',courseId:'c',students}],ordinal:3,subject:'Diseño Gráfico'};
  const headers=[['3er Trimestre'],['Tercero A'],[],[],[]];
  Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
  Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
  const values=headers.map(r=>r.map(formattedValue=>({formattedValue})));
  const row=(name,code='')=>[{}, {formattedValue:code},{formattedValue:name}];
  values.push(row('RIOS   ANA'),row('Paz Luz'),row('Pena Lea'),row('Sol Raul','EST-99'),row('Roca Eva'),
    row('Luna Juan','EST-6'),row('Rico Joel'),row('Rico Joel'));
  values[9][1].userEnteredValue={formulaValue:'=""'};
  const plan=()=>codePlan(scope,[{sheetId:0,title:'3A-D',values}]);
  const before=plan();
  assert.deepEqual(before.rows.map(r=>r.status),['pending','ambiguous','unmatched','conflict','protected','linked','ambiguous','ambiguous','missingRow']);
  assert.equal(before.rows[0].single,true);
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.ok(url.endsWith(':batchUpdate'));
    assert.deepEqual(JSON.parse(init.body).requests,[{updateCells:{start:{sheetId:0,rowIndex:5,columnIndex:1},
      rows:[{values:[{userEnteredValue:{stringValue:'EST-0'}}]}],fields:'userEnteredValue'}}]);
    return Response.json({});
  });
  await writeCodes('test','file',before.rows);
  values.push(values.splice(5,1)[0]);
  assert.notEqual(plan().stamp,before.stamp);
  assert.throws(()=>verifyCodes(before.rows,plan().rows));
  values.at(-1)[1]={formattedValue:'EST-0'};
  verifyCodes(before.rows,plan().rows);
  values.push(row('Otro','EST-0'));
  assert.equal(plan().rows.filter(r=>r.status==='duplicate').length,2);
  assert.throws(()=>verifyCodes(before.rows,plan().rows));
});

import {planHeaders,verifyHeaders,shortTitle} from '../dist/modules/sheets/headers.js';
import {writeHeaders} from '../dist/modules/sheets/header-grid.js';
import {deadline} from '../dist/modules/classroom/work.js';
test('M11.05 · UTC midnight, local calendar and concise title',()=>{
  const dueDate={year:2026,month:1,day:1};
  assert.equal(deadline({dueDate,dueTime:{}},'America/La_Paz'),'2025-12-31');
  assert.equal(deadline({dueDate,dueTime:{hours:4}},'America/La_Paz'),'2026-01-01');
  assert.equal(deadline({},'America/La_Paz'),null);
  assert.equal(shortTitle('Práctica N°2 (Async) Ejemplo 08/09/2026'),'Ejemplo');
  assert.equal(shortTitle('Examen Nº2 Boceto 15/11/2026'),'Boceto');
});
test('M11.05 · use Notika numbering, preserve formulas, gaps, dates and verify values',async t=>{
  const scope={courses:[{id:'c',grade:3,section:'A'}],links:[{tabId:0,tabTitle:'3A-D',courseId:'c'}],
    ordinal:3,subject:'Diseño Gráfico',timeZone:'America/La_Paz',course:'course',
    activities:[{code:'TP04',category:'practice',externalId:'classroom:course:1'}]};
  const work={id:'1',topicId:'t',title:'Práctica N°2 Ejemplo',dueDate:{year:2026,month:9,day:8},dueTime:{hours:22}};
  const src={topics:[{topicId:'t',name:'3er Trimestre'}],works:[work]};
  const headers=[['3er Trimestre'],['Tercero A'],[],[],[]];
  Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
  Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
  const values=headers.map(r=>r.map(formattedValue=>({formattedValue})));
  const grid={tabId:0,title:'3A-D',values,merges:[]};
  const plan=()=>planHeaders(scope,src,[grid]);
  values[3][15]={effectiveFormat:{numberFormat:{type:'DATE'}}};
  const before=plan();
  assert.deepEqual(before.changes.map(c=>c.column+c.row),['P4','P5']);
  assert.equal(before.changes[1].value,'P4 Ejemplo');
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const requests=JSON.parse(init.body).requests;
    assert.deepEqual(requests.map(x=>x.updateCells.start.columnIndex),[15,15]);
    assert.ok(requests.every(x=>x.updateCells.fields==='userEnteredValue'));
    assert.equal(requests[0].updateCells.rows[0].values[0].userEnteredValue.numberValue,before.changes[0].value);
    return Response.json({});
  });
  await writeHeaders('test','file',before.changes);
  await assert.rejects(writeHeaders('test','file',[{...before.changes[0],column:'L'}]));
  assert.throws(()=>verifyHeaders(before,plan()));
  Object.assign(values[3][15],{userEnteredValue:{numberValue:before.changes[0].value},formattedValue:'8/9/2026'});
  values[4][15]={userEnteredValue:{stringValue:'P4 Ejemplo'},formattedValue:'P4 Ejemplo'};
  verifyHeaders(before,plan());assert.equal(plan().changes.length,0);
  values[4][15]={userEnteredValue:{formulaValue:'=""'}};
  assert.equal(plan().rows[0].status,'conflict');
  assert.notEqual(plan().stamp,before.stamp);
  values[4][15]={};delete work.dueDate;
  assert.deepEqual(plan().changes.map(c=>c.row),[5]);
  grid.merges.push({startRowIndex:3,endRowIndex:5,startColumnIndex:15,endColumnIndex:16});
  assert.equal(plan().rows[0].status,'ambiguous');
  scope.activities[0].code='TP08';assert.equal(plan().rows[0].status,'capacity');
});

import {compareCell,readSnapshot,syncPreview} from '../dist/modules/sheets/preview.js';
test('M11.06 · never propose unassigned, pending, ambiguous or protected cells',()=>{
  const read=(patch={},value,block='')=>compareCell({status:'graded',draft:20,draftStatus:'pending',original:10,...patch},
    value==null?undefined:{userEnteredValue:typeof value==='number'?{numberValue:value}:value},40,block);
  assert.equal(read().status,'create');
  assert.equal(read({published:10},10).status,'change');
  assert.equal(read({},20).status,'same');
  assert.equal(read({},10).status,'conflict');
  assert.equal(read({published:10},8).status,'conflict');
  assert.equal(read({}, {formulaValue:'=20'}).status,'conflict');
  assert.equal(read({}, {stringValue:'20'}).status,'conflict');
  assert.equal(read({draft:41}).status,'conflict');
  assert.equal(read({status:'review'}).status,'conflict');
  assert.equal(read({localExcluded:true}).proposal,null);
  assert.equal(read({status:'unassigned'}).status,'excluded');
  assert.equal(read({status:'pendingGrade'}).proposal,null);
  assert.equal(read({basis:'zero',draft:1}).original,0);
  assert.equal(read({basis:'pendingDelivery',draft:1}).original,null);
  assert.equal(read({source:'manual',history:[{reason:'Recuperatorio'}]}).reason,'Recuperatorio');
  assert.equal(read({},undefined,'SIGLA').status,'conflict');
});
test('M11.06 · join by verified SIGLA, never by list number, recheck after a reorder',async t=>{
  const link={tabId:7,tabTitle:'3A-D',courseId:'c'};
  const scope={links:[link],courses:[{id:'c',grade:3,section:'A'}],ordinal:3,subject:'Diseño Gráfico',course:'a',
    activities:[{code:'TP03',category:'practice',externalId:'classroom:a:1'}]};
  const source={topics:[{topicId:'t',name:'3er Trimestre'}],works:[{topicId:'t',id:'1',title:'Ejemplo'}]};
  const student={studentCode:'EST-1',displayName:'Paz Ana',enrolled:true};
  const roster={...scope,targets:[{...link,students:[student]}]};
  const book={activities:[{code:'TP03',max:40}],students:[{...student,cells:[{status:'graded',draftStatus:'pending',draft:12}]}]};
  const header=[['3er Trimestre'],['Tercero A'],[],[],[]];
  Object.assign(header[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
  Object.assign(header[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
  header[4][14]='P3 Ejemplo';
  const str=formattedValue=>({formattedValue,userEnteredValue:{stringValue:formattedValue}});
  const identities=[['EST-2','Otro Estudiante'],['EST-1','Paz Ana']].map(r=>({values:r.map(str)}));
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.method,'GET');
    assert.equal(new URL(url).searchParams.getAll('ranges').length,4);
    return Response.json({spreadsheetId:'f',sheets:[{properties:{sheetId:7,title:'3A-D'},data:[
      {rowData:header.map(r=>({values:Array.from(r,x=>x?str(x):{})}))},
      {startRow:5,startColumn:1,rowData:identities},{startRow:5,startColumn:6},{startRow:5,startColumn:12}]}]});
  });
  const run=async()=>syncPreview(scope,roster,book,source,await readSnapshot('test','f',[link])).students[0].cells[0];
  assert.equal((await run()).address,'O7');
  identities.reverse();assert.equal((await run()).address,'O6');
  header[4][14]='Otro';assert.equal((await run()).status,'conflict');
  header[4][14]='P3 Ejemplo';identities[1].values[0]=str('EST-1');
  assert.equal((await run()).address,'');
  assert.equal((await run()).status,'conflict');
});

import {gradeRequests,sendGrades,approvedRows} from '../dist/modules/sheets/send.js';
test('M11.08 · send numeric values only, no duplicate writes or retry on ambiguous response',async t=>{
  const row={cell:'G6',tabId:0,score:1,max:45,unchanged:false};
  for(const patch of [{cell:'L6'},{cell:'F6'},{cell:'D6'},{cell:'T6'},{cell:'G5'},{score:46},{score:0},{tabId:-1}]){
    assert.throws(()=>gradeRequests([{...row,...patch}]));
  }
  assert.throws(()=>gradeRequests([row,row]));
  let calls=0;
  const id='s'.repeat(32);
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls++;
    assert.equal(url,'https://sheets.googleapis.com/v4/spreadsheets/'+id+':batchUpdate');
    assert.deepEqual(JSON.parse(init.body),{requests:[{updateCells:{start:{sheetId:0,rowIndex:5,columnIndex:6},
      rows:[{values:[{userEnteredValue:{numberValue:1}}]}],fields:'userEnteredValue'}}]});
    return Response.json({spreadsheetId:id,replies:calls===1?[{}]:[]});
  });
  assert.equal(await sendGrades('test',id,[{...row,unchanged:true}]),0);
  assert.equal(await sendGrades('test',id,[row,{...row,cell:'M6',unchanged:true}]),1);
  await assert.rejects(sendGrades('test',id,[row]));
  assert.equal(calls,2);
});
test('M11.08 · only current, assigned and approved exact targets may be sent',()=>{
  const key='b'.repeat(64);
  const cell={address:'G6',decision:'approved',status:'create',syncKey:key,proposal:23};
  const grade={gradeId:'g',approvalId:'a',historyId:'h',draftStatus:'approved',approvalStamp:key,
    revision:3,draftRevision:3,status:'graded',draft:23};
  const book={activities:[{linked:true,id:'activity',max:45}],students:[{seatId:'seat',studentCode:'EST-01',cells:[grade]}]};
  const scope={fileId:'f',ordinal:3,classId:'c',links:[{tabTitle:'3A-D',tabId:0,courseId:'p'}]};
  const view={...scope,activities:[{code:'E1'}],headers:[{code:'E1',tab:'3A-D',column:'G',status:'same',title:'E1 Examen'}],
    students:[{tab:'3A-D',studentCode:'EST-01',cells:[cell]}]};
  const read=()=>approvedRows(scope,book,view,[key]);
  assert.equal(read()[0].cell,'G6');
  for(const patch of [{draftStatus:'pending'},{revision:4},{approvalStamp:'other'},{draft:21},{status:'unassigned'},{localExcluded:true}]){
    book.students[0].cells[0]={...grade,...patch};assert.throws(read);
  }
  book.students[0].cells[0]=grade;
  for(const patch of [{status:'conflict'},{address:'H6'},{syncKey:undefined},{decision:'pending'}]){
    view.students[0].cells[0]={...cell,...patch};assert.throws(read);
  }
});

import {publishVerified} from '../dist/modules/sheets/verify.js';
async function simulateVerification(grids,scenario){
  const links=grids.map(g=>({tabId:g.tabId,tabTitle:g.title,courseId:g.title[1]}));
  const activities=[{code:'EX01',id:'e',category:'exam',max:45,title:'Ejemplo'},{code:'TP01',id:'p',category:'practice',max:40,title:'Boceto'}]
    .map(a=>({...a,linked:true,externalId:'classroom:course:'+a.id}));
  const scope={fileId:'f'.repeat(30),classId:'c',ordinal:3,subject:'Diseño Gráfico',course:'course',classRevision:5,links,
    courses:links.map(l=>({id:l.courseId,grade:3,section:l.courseId})),activities};
  const source={topics:[{topicId:'t',name:'3er Trimestre'}],works:activities.map(a=>({id:a.id,title:a.title,topicId:'t'}))};
  const targets=links.map((l,i)=>({...l,students:[5,6].map(n=>({studentCode:'EST-'+(100+i*10+n),
    displayName:'Estudiante ficticio '+(i*10+n),enrolled:true}))}));
  const roster={...scope,targets};
  const students=targets.flatMap((t,i)=>t.students.map((p,j)=>({...p,seatId:p.studentCode,cells:activities.map((a,k)=>
    j!==k?{status:'unassigned'}:{gradeId:p.studentCode,historyId:'h'+p.studentCode,draftStatus:'pending',revision:2,draftRevision:2,
      published:10,publicationVersion:1,status:'graded',draft:(j?22:35)+i})})));
  const book={students,activities,classId:'c',averageVisible:{exam:true,practice:false}};
  const before=structuredClone(grids);
  for(const g of before)for(const [r,c] of [[5,6],[6,12]])g.values[r][c]={userEnteredValue:{numberValue:10}};
  const plan=syncPreview(scope,roster,book,source,before);
  const items=[],attempts=[],maps=[],proposals=[],keys=[],averages=[],writes=[],events=[];
  const at=new Date(1000);
  students.forEach((p,i)=>{
    const j=i%2,g=p.cells[j],id=g.gradeId,link=links[Math.floor(i/2)],cell=plan.students[i].cells[j];
    assert.ok(cell.key,cell.detail);
    keys.push(cell.key);
    Object.assign(g,{approvalStamp:cell.key,approvalId:id,attemptId:id,draftStatus:'syncing'});
    items.push({_id:id,gradeId:id,gradeHistoryId:g.historyId,ownerUserId:'owner',decision:'approved',decidedAt:at,
      reviewBatchId:'batch',fingerprint:cell.key,fileId:scope.fileId,tabId:link.tabId,studentCode:id,cell:cell.address,score:g.draft,revision:2});
    attempts.push({_id:id,gradeId:id,reviewItemId:id,sheetMappingId:id,mappingVersion:1,status:j?'unknown':'written',
      startedAt:at,reauthenticatedAt:at,studentCode:id,cell:cell.address,revision:2,sentScore:g.draft,...(j?{}:{writtenAt:at})});
    maps.push({_id:id,periodId:'term',courseId:link.courseId,sheetRef:String(link.tabId),version:1,studentCodeColumn:'B',
      columns:[{assessmentId:activities[j].id,column:cell.address[0],expectedHeader:j?'P1 Boceto':'E1 Ejemplo'}]});
    proposals.push({_id:g.historyId,gradeId:id,revision:2,sequence:1,result:'graded',score:g.draft});
  });
  const copy=structuredClone(grids);
  if(scenario==='partial')copy[0].values[5][6]={userEnteredValue:{formulaValue:'=35'}};
  if(scenario==='retry')copy[0].values[5][6]={userEnteredValue:{numberValue:10}};
  if(scenario==='moved')copy[0].values[5][1]={userEnteredValue:{stringValue:'EST-500'}};
  if(scenario==='revoked')items[0].decision='superseded';
  if(scenario==='stale')maps[0].version++;
  const query=x=>({session:async()=>x}),find=x=>()=>query(x);
  const models={periods:{findOne:find({_id:'term'})},sheetMappings:{find:find(maps)},reviewItems:{find:find(items)},
    reviewBatches:{find:find([{_id:'batch'}])},gradeHistory:{find:find(proposals),insertMany:async x=>events.push(...x)},
    syncAttempts:{find:()=>query(attempts.filter(a=>['unknown','written'].includes(a.status))),bulkWrite:async ops=>{
      for(const {updateOne:o} of ops)Object.assign(attempts.find(a=>a._id===o.filter._id),o.update.$set);
      return {matchedCount:ops.length}}},
    grades:{bulkWrite:async ops=>{writes.push(...ops);return {matchedCount:ops.length}}},
    classes:{updateOne:async()=>({matchedCount:1}),findOne:find({gradingTerms:[{periodId:'term',categories:activities.map(a=>({
      categoryId:a.id,code:a.category,averageVisible:a.category==='exam',maxPoints:a.max}))}]})},
    averagePublications:{find:find([]),insertMany:async x=>averages.push(...x)}};
  const run=()=>publishVerified(models,{},structuredClone([scope,roster,book,source,copy]),keys,'owner');
  const result=await run();
  assert.equal((await run()).published,0);
  assert.equal(events.length,result.published*2);
  assert.equal(writes.length,students.length);
  assert.ok(averages.every(a=>a.categoryId==='e' && a.gradeVersions[0].version===2));
  assert.equal(averages.length,links.length-(scenario==='ok'?0:1));
  if(scenario!=='ok')assert.equal(writes[0].updateOne.update.$set.published,undefined);
  return result;
}
for(const scenario of ['ok','partial','retry','moved','revoked','stale']){
  test('M11.09 · verify and replay '+scenario,async()=>{
    const headers=[['3er Trimestre'],['Tercero A'],[],[],[],['','EST-105','Estudiante ficticio 5'],['','EST-106','Estudiante ficticio 6']];
    Object.assign(headers[2],{1:'SIGLA',2:'Nombre',6:'Saber',12:'Hacer'});
    Object.assign(headers[3],{11:'PROMEDIO SABER',19:'PROMEDIO HACER'});
    Object.assign(headers[4],{6:'E1 Ejemplo',12:'P1 Boceto'});
    const values=headers.map(r=>r.map(v=>({formattedValue:v,userEnteredValue:{stringValue:v}})));
    values[5][6]={userEnteredValue:{numberValue:35}};
    values[6][12]={userEnteredValue:{numberValue:22}};
    const result=await simulateVerification([{tabId:1,sheetId:1,title:'3A-D',values,merges:[]}],scenario);
    assert.deepEqual(result,{published:scenario==='ok'?2:1,retry:+(scenario==='retry'),review:+!['ok','retry'].includes(scenario),unresolved:0});
  });
}
