import test from 'node:test';
import assert from 'node:assert/strict';
import { allowed,batch,change,inspectRows } from '../scripts/dev-data.mjs';
import { build } from '../fixtures/build.mjs';
import mongoose from 'mongoose';

test('reject production, missing environment and unpinned development clusters',()=>{
  const env={APP_ENV:'development',MONGODB_DB:'notika_dev',MONGODB_URI:'mongodb+srv://notika_api_dev:demo@notika-dev.fake.mongodb.net/notika_dev?authSource=admin'};
  for(const config of [{},env,{...env,APP_ENV:'production'},{...env,VERCEL:'1'}]) assert(!allowed(config));
});
test('never adopt foreign IDs, altered documents or unexpected batch members',()=>{
  const original={_id:'demo',fixtureBatch:batch,score:30};
  for(const row of [{...original,fixtureBatch:null},{...original,score:40},{...original,_id:'other'}])
    assert.throws(()=>inspectRows([original],[row]));
});
test('isolated fixture store: repeat load, reject partial batches, preserve foreign records',async()=>{
  const data=mongoose.mongo.BSON.EJSON.deserialize(build());
  const store={};
  for(const [name,rows] of Object.entries(data)){
    store[name]=[{_id:'foreign'}];
    for(const row of rows) row.fixtureBatch=batch;
  }
  const db={collection(name){return {
    find({$or}){return {toArray:()=>store[name].filter(r=>r.fixtureBatch===$or[0].fixtureBatch || $or[1]._id.$in.includes(r._id))}},
    insertMany(rows){store[name].push(...rows);return {insertedCount:rows.length}},
    deleteMany(filter){
      const before=store[name].length;
      store[name]=store[name].filter(r=>r.fixtureBatch!==filter.fixtureBatch || !filter._id.$in.includes(r._id));
      return {deletedCount:before-store[name].length};
    }
  }}};
  const run=(action,count)=>change(db,data,{inTransaction:()=>true},action,count);
  assert.equal(await run('seed'),259);
  assert.equal(await run('seed'),0);
  await assert.rejects(run('reset',258));
  const row=store.users.pop();
  await assert.rejects(run('reset',259));
  store.users.push(row);
  assert.equal(await run('reset',259),259);
  for(const rows of Object.values(store)) assert.deepEqual(rows,[{_id:'foreign'}]);
});
