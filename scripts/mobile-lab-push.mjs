// Only the disposable M16 replica set is eligible. No .env, token arguments or retries.
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const host = '127.0.0.1:27616';
const client = new mongoose.mongo.MongoClient('mongodb://' + host + '/notika_m16_local?directConnection=true', {
  serverSelectionTimeoutMS: 2500,
});
async function run() {
  const db = client.db();
  const hello = await db.command({hello:1});
  if (hello.setName !== 'notikaM16' || hello.hosts?.length !== 1 || hello.hosts[0] !== host) throw Error();
  const user = await db.collection('users').findOne({
    identityNumber:'DEMO-A', active:true, systemRole:{$exists:false}, 'session.channel':'mobile',
    'session.expiresAt':{$gt:new Date()},
  },{projection:{'session.pushDeviceId':1}});
  const id = user?.session?.pushDeviceId;
  if (!id) return console.log('Falta vincular la sesión ficticia activa.');
  const device = await db.collection('devices').findOne({
    _id:id,userId:user._id,active:true,platform:'android',pushEnabled:true,
    registeredAt:{$gt:new Date(Date.now()-600000)},
  });
  if (!/^Expo(nent)?PushToken\[[\w-]{1,256}\]$/.test(device?.pushToken ?? '') ||
      createHash('sha256').update(device.pushToken).digest('hex').slice(0,24)!==String(id)) throw Error();
  console.log('Destino comprobado · DEMO-A · Android · sesión vigente');
  if (process.argv[2] !== '--send-once') return;
  const marker = new URL('../.m16-local/push-'+device.registeredAt.getTime()+'.json',import.meta.url);
  await writeFile(marker,'{}',{flag:'wx'});
  const response = await fetch('https://exp.host/--/api/v2/push/send',{
    method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(15000),
    body:JSON.stringify([{to:device.pushToken,channelId:'notika',title:'Notika',
      body:'Aviso de prueba de Notika.',sound:'default',priority:'high',ttl:300}]),
  });
  if (!response.ok) throw Error();
  const ticket = (await response.json()).data?.[0];
  if (ticket?.status !== 'ok' || !ticket.id) throw Error();
  await writeFile(marker,JSON.stringify({id:ticket.id}));
  console.log('Expo aceptó el aviso. Verificar recepción en pantalla.');
}
try { await run(); } catch { console.error('Prueba bloqueada o envío sin confirmar. No se reintentará.'); process.exitCode=1; }
finally { await client.close(); }
