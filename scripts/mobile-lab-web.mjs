// Companion to mobile-lab.mjs. Does not read .env or connect to Atlas.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {createApp} from '../dist/main.js';
import {DatabaseService} from '../dist/database/database.service.js';
import {hashPassword} from '../dist/modules/auth/password.js';
import {configureLabPush} from '../dist/modules/notifications/push.js';

const app=await createApp();
app.useLogger(['error','warn']);
const db=app.get(DatabaseService);
const m=db.models, connection=m.users.db;
const host='127.0.0.1:27616';
await connection.openUri('mongodb://'+host+'/notika_m16_local?directConnection=true',
  {autoCreate:false,autoIndex:false,serverSelectionTimeoutMS:3000});
const hello=await connection.db.command({hello:1});
assert.equal(hello.setName,'notikaM16');
assert.deepEqual(hello.hosts,[host]);
db.ready=async()=>connection.readyState===1;
const student=await m.users.findOne({identityNumber:'DEMO-A',active:true,
  'session.channel':'mobile','session.refreshExpiresAt':{$gt:new Date()}}).select('+session');
const device=await m.devices.findOne({_id:student?.session?.pushDeviceId,userId:student?._id,
  active:true,pushEnabled:true,platform:'android'}).select('+pushToken');
assert.ok(student && device && device.pushToken,'Vincula primero el Android de prueba');
assert.equal(createHash('sha256').update(device.pushToken).digest('hex').slice(0,24),device.id);
const owner=await m.users.findOne({username:'demo-admin',systemRole:'owner',active:true});
assert.ok(owner);
const password=randomBytes(18).toString('hex');
const passwordHash=await hashPassword(password);
const ownerFilter={_id:owner._id,username:'demo-admin',systemRole:'owner'};
await m.users.updateOne(ownerFilter,{$set:{passwordHash},$unset:{session:1}});
await writeFile(new URL('../.m16-local/panel.txt',import.meta.url),'demo-admin\n'+password+'\n',{mode:0o600});
let attempted=false;
configureLabPush(m,{userId:student.id,deviceId:device.id,gradePilot:true,available:()=>!attempted,async send(message){
  if(attempted || message.to!==device.pushToken)return 'failed';
  attempted=true;
  const res=await fetch('https://exp.host/--/api/v2/push/send',{
    method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(10000),
    body:JSON.stringify([{...message,channelId:'notika',sound:'default',priority:'high',ttl:300}]),
  });
  if(!res.ok)return 'uncertain';
  const ticket=(await res.json()).data?.[0];
  if(ticket?.details?.error==='DeviceNotRegistered')return 'DeviceNotRegistered';
  if(ticket?.status!=='ok' || !ticket.id)return ticket?.status==='error'?'failed':'uncertain';
  await writeFile(new URL('../.m16-local/web-ticket.json',import.meta.url),JSON.stringify({id:ticket.id}));
  return 'accepted';
}});
await app.listen(14017,'127.0.0.1');
console.log('Panel aislado listo. Un aviso como máximo por ejecución.');
async function close(){
  await m.users.updateOne({...ownerFilter,passwordHash},{$unset:{passwordHash:1,session:1}});
  await app.close();
}
process.once('SIGINT',close);
process.once('SIGTERM',close);
