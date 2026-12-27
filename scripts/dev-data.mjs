import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import mongoose from 'mongoose';
import { build } from '../fixtures/build.mjs';
import { registerModels } from '../dist/database/models.js';
import { isDevelopmentTarget } from './check-dev.mjs';

export const batch = 'notika-demo-m03-v1';
const hostPin = 'bf9004c39bab8098b21daff65dffb1c1554b07eb96ec75ee89894e7eb22ac451';
export function allowed(env) {
  return isDevelopmentTarget(env) && !env.CI && !env.RENDER && !env.RAILWAY_ENVIRONMENT &&
    createHash('sha256').update(new URL(env.MONGODB_URI).host).digest('hex') === hostPin;
}

export async function withDev(run, { prepareTeachers = false } = {}) {
  process.loadEnvFile();
  assert(allowed(process.env));
  const c = mongoose.createConnection();
  try {
    const models = registerModels(c);
    await c.openUri(process.env.MONGODB_URI, {autoIndex:false,autoCreate:false,serverSelectionTimeoutMS:8000});
    const db = c.db;
    assert.equal(db.databaseName,'notika_dev');
    const { authInfo } = await db.admin().command({connectionStatus:1});
    assert.deepEqual(authInfo.authenticatedUserRoles,[{role:'readWrite',db:'notika_dev'}]);
    assert.deepEqual(authInfo.authenticatedUsers,[{user:'notika_api_dev',db:'admin'}]);
    let collections = await db.listCollections().toArray();
    if (prepareTeachers && !collections.some(row=>row.name==='teachers')) {
      assert.deepEqual(collections.filter(x=>x.type==='collection').map(x=>x.name).sort(),
        Object.keys(models).filter(name=>name!=='teachers').sort());
      await db.createCollection('teachers');
      collections = await db.listCollections().toArray();
    }
    assert.deepEqual(collections.filter(x=>x.type==='collection').map(x=>x.name).sort(),Object.keys(models).sort());
    const data = mongoose.mongo.BSON.EJSON.deserialize(build());
    assert.deepEqual(Object.keys(data).sort(), Object.keys(models).sort());
    for (const [name, docs] of Object.entries(data)) {
      for (const doc of docs) {
        await new models[name](doc).validate();
        doc.fixtureBatch = batch;
      }
    }
    return await run(c,data);
  } finally {
    await c.destroy();
  }
}

// Only accept an absent or intact batch. Never adopt matching IDs from other sources.
export function inspectRows(expected, found) {
  const byId = new Map(expected.map(row=>[String(row._id),row]));
  for (const row of found) {
    assert.equal(row.fixtureBatch,batch);
    assert.deepEqual(row,byId.get(String(row._id)));
  }
  return found.length;
}

export async function inspect(db,data,session) {
  let count=0;
  for(const [name,docs] of Object.entries(data)) {
    const found=await db.collection(name).find({$or:[
      {fixtureBatch:batch},{_id:{$in:docs.map(d=>d._id)}}
    ]},{session}).toArray();
    count+=inspectRows(docs,found);
  }
  assert(count===0 || count===Object.values(data).flat().length);
  return count;
}

export async function change(db,data,session,action,expectedCount) {
  assert(session.inTransaction());
  assert(['seed','reset'].includes(action));
  const count=await inspect(db,data,session);
  if (action==='reset') assert.equal(count,expectedCount);
  if (action==='seed' ? count>0 : count===0) return 0;
  let changed=0;
  for (const [name,docs] of Object.entries(data)) {
    if (!docs.length) continue;
    const collection=db.collection(name);
    if(action==='seed') {
      changed+=(await collection.insertMany(docs,{session})).insertedCount;
    } else {
      changed+=(await collection.deleteMany({fixtureBatch:batch,_id:{$in:docs.map(d=>d._id)}},{session})).deletedCount;
    }
  }
  assert.equal(changed,Object.values(data).flat().length);
  return changed;
}

async function execute(c,data) {
  const action=process.argv[2];
  assert(['seed','reset'].includes(action));
  const count=await inspect(c.db,data);
  console.log('notika_dev |',batch,'| documentos presentes:',count);
  if(action==='reset') {
    if(!count || !process.stdin.isTTY || !process.stdout.isTTY) {
      console.log('Sin cambios. La limpieza requiere un lote presente y una terminal interactiva.');
      return;
    }
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try {
      const answer=await rl.question('Para retirar solo este lote escribe LIMPIAR notika_dev: ');
      if(answer!=='LIMPIAR notika_dev') return console.log('Cancelado.');
    } finally { rl.close(); }
  }
  const changed=await c.getClient().withSession(session=>session.withTransaction(
    ()=>change(c.db,data,session,action,count),{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}}
  ));
  console.log('Cambios confirmados:',changed);
  const finalCount=await inspect(c.db,data);
  assert.equal(finalCount,action==='seed'?Object.values(data).flat().length:0);
  console.log('Documentos ficticios verificados:',finalCount);
}

if(import.meta.main) {
  withDev(execute).catch(error=>{
    console.error('Operación detenida. Revisa destino, permisos, integridad del lote y conexión.',error.name,error.code??'');
    process.exitCode=1;
  });
}
