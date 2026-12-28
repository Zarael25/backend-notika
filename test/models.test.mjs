import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { registerModels } from '../dist/database/models.js';
import { build, load } from '../fixtures/build.mjs';
import { prepareNewStudent } from '../dist/modules/users/student-record.js';

const db = mongoose.createConnection();
after(()=>db.destroy());
const models = registerModels(db);
const rows = build();
const decode = obj => mongoose.mongo.BSON.EJSON.deserialize(obj);
const studentInput={identityNumber:'00123-X',displayName:' Luna Ana María '};
test('new student keeps the combined name, identity and ignores imported list numbers',async()=>{
  const {account}=prepareNewStudent({...studentInput,hasSingleSurname:' True ',active:'FALSE',listNumber:'07'});
  assert.deepEqual(account,{identityNumber:'00123-X',active:false,
    profile:{displayName:'Luna Ana María',hasSingleSurname:true}});
  assert.deepEqual(prepareNewStudent({...studentInput,hasSingleSurname:true,active:false}),{account});
  const user=new models.users({...decode(rows.users.find(u=>u.studentCode)),...account});
  await user.validate();
  assert.equal(user.profile.hasSingleSurname,true);
});
test('empty marks, text and native booleans use the same new account rules',()=>{
  for(const value of [undefined,null,' ','']){
    const {account}=prepareNewStudent({...studentInput,identityNumber:123,active:value,hasSingleSurname:value});
    assert.equal(account.active,true);
    assert.equal(account.profile.hasSingleSurname,false);
    assert.equal(account.identityNumber,'123');
  }
  const {account}=prepareNewStudent({...studentInput,active:false,hasSingleSurname:true});
  assert.equal(account.active,false);
  assert.equal(account.profile.hasSingleSurname,true);
});
test('invalid student cells report the field without the input value',()=>{
  for(const [field,value] of [['identityNumber',1.5],['identityNumber',''],['displayName',' '],
    ['hasSingleSurname','maybe'],['active',0],
    ['email','bad'],['mobilePhone','12']]){
    assert.throws(()=>prepareNewStudent({...studentInput,[field]:value}),{message:field});
  }
});
test('24 models validate all 259 documents without losing fields',async()=>{
  assert.deepEqual(Object.keys(models).sort(),Object.keys(rows).sort());
  assert.equal(Object.values(rows).flat().length,259);
  for(const [key,items] of Object.entries(rows)) for(const item of items){
    const doc = new models[key](decode(item));
    await doc.validate();
    assert.deepEqual(mongoose.mongo.BSON.EJSON.serialize(doc.toObject()),item);
  }
});
test('all unique keys and partial filters match the catalog',()=>{
  const expected=load('indexes.json').filter(x=>x.unique);
  assert.equal(expected.length,22);
  assert.equal(Object.values(models).flatMap(m=>m.schema.indexes()).length,22);
  for(const spec of expected){
    const pair=models[spec.collection].schema.indexes().find(([key])=>JSON.stringify(key)===JSON.stringify(spec.key));
    assert.equal(pair[1].unique,true);
    assert.deepEqual(pair[1].partialFilterExpression,spec.partialFilterExpression);
  }
});
for(const [name,key,change] of [
  ['duplicate period','classes',d=>d.gradingTerms[1]=d.gradingTerms[0]],
  ['duplicate category','classes',d=>d.gradingTerms[0].categories[1].code='practice'],
  ['duplicate grant','classes',d=>d.grants.push(d.grants[0])],
  ['assistant approval','classes',d=>d.grants[0].permissions.push('approve')],
  ['visible without authorization','classes',d=>d.gradingTerms[0].categories[0].averageVisible=true],
  ['zero','grades',d=>d.published.score=0],
  ['unassigned publication','grades',d=>d.assignmentStatus='unassigned'],
  ['excess points','importRows',d=>d.score=d.maxScore+1],
  ['non-delivery','gradeHistory',d=>d.score=2],
  ['missing approval actor','reviewItems',d=>delete d.decidedBy],
  ['read mismatch','syncAttempts',d=>d.readScore=2],
  ['missing verification time','syncAttempts',d=>delete d.verifiedAt],
  ['overwrite code','sheetMappings',d=>d.columns[0].column=d.studentCodeColumn],
  ['duplicate source','averagePublications',d=>d.gradeVersions.push(d.gradeVersions[0])],
]){
  test('reject '+name,async()=>{
    const data=decode(rows[key][0]);
    change(data);
    await assert.rejects(new models[key](data).validate(),mongoose.Error.ValidationError);
  });
}

test('registration preserves names, connection ownership and existing models', async () => {
  const second = mongoose.createConnection();
  try {
    const initial = { ...models };
    const repeated = registerModels(db);
    const isolated = registerModels(second);
    for (const [name, model] of Object.entries(initial)) {
      assert.equal(repeated[name], model);
      assert.equal(model.collection.name, name);
      assert.equal(model.db, db);
      assert.equal(isolated[name].db, second);
      assert.notEqual(isolated[name], model);
    }
  } finally {
    await second.destroy();
  }
});

test('global identities do not require memberships and cannot be students',async()=>{
  for (const systemRole of ['owner','assistant']) {
    await new models.users({...decode(rows.users[0]),systemRole}).validate();
    await assert.rejects(new models.users({...decode(rows.users[2]),systemRole}).validate());
  }
  await assert.rejects(new models.users({...decode(rows.users[0]),systemRole:'admin'}).validate());
});

test('teachers are independent of accounts and classes keep exactly one teacher reference',async()=>{
  const institutionId = new mongoose.Types.ObjectId();
  const teacher = new models.teachers({institutionId,displayName:'Docente de prueba'});
  await teacher.validate();
  assert.equal(teacher.userId,undefined);
  assert.equal(teacher.active,true);
  await assert.rejects(new models.teachers({institutionId,displayName:'  '}).validate());
  const group = decode(rows.classes[0]);
  group.teacherId=teacher._id;
  await assert.rejects(new models.classes(group).validate());
  delete group.teacherMembershipId;
  await new models.classes(group).validate();
  delete group.teacherId;
  await assert.rejects(new models.classes(group).validate());
});

test('subject colors and institutional block codes are normalized and validated',async()=>{
  const school = decode(rows.institutions[0]);
  school.exclusiveBlocks=[{code:' tech ',name:'Tecnología'},{code:'PE',name:'Educación Física'}];
  const document = new models.institutions(school);
  await document.validate();
  assert.equal(document.exclusiveBlocks[0].code,'TECH');
  school.exclusiveBlocks.push({code:'TECH',name:'Repetido'});
  await assert.rejects(new models.institutions(school).validate());
  const fields={institutionId:school._id,name:'Diseño',color:'#ab35cd',specialtyBlockCode:' tech '};
  const subject = new models.subjects(fields);
  await subject.validate();
  assert.equal(subject.color,'#AB35CD');
  assert.equal(subject.specialtyBlockCode,'TECH');
  for (const color of ['red','#000','112233','#ZZ0000','',null]) {
    await assert.rejects(new models.subjects({...fields,color}).validate());
  }
});
