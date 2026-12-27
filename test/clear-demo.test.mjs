import test from 'node:test';
import assert from 'node:assert/strict';
import { preview, clearDemo } from '../scripts/clear-demo.mjs';
import { batch } from '../scripts/dev-data.mjs';

function example(){
  const data={users:[{_id:'a'}],auditEvents:[]};
  const rows={users:[{_id:'a',fixtureBatch:batch,active:true}],auditEvents:[{_id:'b',actorUserId:'a'}]};
  const db={databaseName:'notika_dev',collection:name=>({
    find:()=>({sort:()=>rows[name]}),
    deleteMany:async(filter,{session})=>{
      assert.ok(session);
      const count=rows[name].length;
      rows[name]=rows[name].filter(row=>!filter._id.$in.includes(row._id));
      return {deletedCount:count-rows[name].length};
    },
  })};
  return {data,rows,db,connection:{db,transaction:run=>run({})}};
}
test('clear only confirmed demo rows and their audit trail',async()=>{
  const {db,data,connection}=example();
  const before=await preview(db,data);
  for (const answer of ['','VACIAR notika_dev 1','VACIAR otra 2'])
    assert.equal(await clearDemo(connection,data,before,answer),false);
  assert.equal((await preview(db,data)).total,2);
  assert.ok(await clearDemo(connection,data,before,'VACIAR notika_dev 2'));
  assert.equal((await preview(db,data)).total,0);
});
test('refuse a changed snapshot, foreign documents and other databases',async()=>{
  const {db,data,connection,rows}=example();
  const before=await preview(db,data);
  rows.users[0].active=false;
  await assert.rejects(clearDemo(connection,data,before,'VACIAR notika_dev 2'),/cambiaron/);
  rows.auditEvents.push({_id:'z',actorUserId:'other'});
  await assert.rejects(preview(db,data),/ajenos/);
  rows.users.push({_id:'real',fixtureBatch:batch});
  await assert.rejects(preview(db,data),/ajenos/);
  db.databaseName='other';
  await assert.rejects(preview(db,data),/Destino/);
});
