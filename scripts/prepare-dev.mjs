import mongoose from 'mongoose';
import assert from 'node:assert/strict';
import { isDevelopmentTarget } from './check-dev.mjs';
import { registerModels } from '../dist/database/models.js';

const connection = mongoose.createConnection();
try {
  process.loadEnvFile();
  assert(isDevelopmentTarget(process.env));
  const models = registerModels(connection);
  await connection.openUri(process.env.MONGODB_URI, {
    autoIndex:false, autoCreate:false, serverSelectionTimeoutMS:8000,
  });
  const db = connection.db;
  assert.equal(db.databaseName,'notika_dev');
  const status = await db.admin().command({connectionStatus:1});
  assert.deepEqual(status.authInfo.authenticatedUserRoles,[{role:'readWrite',db:'notika_dev'}]);
  const existing = await db.listCollections().toArray();
  for (const collection of existing) {
    assert(Object.hasOwn(models,collection.name) && collection.type==='collection');
    assert.equal(await db.collection(collection.name).findOne({}, {projection:{_id:1}}),null);
  }
  let count=0;
  for (const [name,model] of Object.entries(models)) {
    if (!existing.some(c=>c.name===name)) await db.createCollection(name);
    const collection=db.collection(name);
    for (const [key,options] of model.schema.indexes()) {
      await collection.createIndex(key,options.partialFilterExpression ? {unique:true,partialFilterExpression:options.partialFilterExpression} : {unique:true});
    }
    const actual = await collection.indexes();
    for (const [key,options] of model.schema.indexes()) {
      const index = actual.find(i=>JSON.stringify(i.key)===JSON.stringify(key));
      assert(index?.unique);
      assert.deepEqual(index.partialFilterExpression,options.partialFilterExpression);
      count++;
    }
  }
  console.log('Verified collections:',Object.keys(models).length,'unique indexes:', count);
} catch(error) {
  console.error('Preparation stopped:',error.name,error.code ?? '',error.codeName ?? '');
  process.exitCode=1;
} finally {
  await connection.destroy();
}

