import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { registerModels } from '../dist/database/models.js';
import { build, load } from '../fixtures/build.mjs';

const db = mongoose.createConnection();
after(()=>db.destroy());
const models = registerModels(db);
const rows = build();
const decode = obj => mongoose.mongo.BSON.EJSON.deserialize(obj);
test('23 models validate all 259 documents without losing fields',async()=>{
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
  assert.equal(expected.length,18);
  assert.equal(Object.values(models).flatMap(m=>m.schema.indexes()).length,18);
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
