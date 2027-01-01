// Standalone, loopback-only mobile lab. This runner never loads the development .env.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createApp } from '../dist/main.js';
import { DatabaseService } from '../dist/database/database.service.js';
import { hashPassword } from '../dist/modules/auth/password.js';
import { build } from '../fixtures/build.mjs';

const root=new URL('../.m16-local/',import.meta.url);
const folder=new URL('data/',root);
const access=new URL('acceso.txt',root);
const host='127.0.0.1:27616';
const uri='mongodb://'+host+'/notika_m16_local?directConnection=true';
const options={autoCreate:false,autoIndex:false,serverSelectionTimeoutMS:1200};
const base='http://127.0.0.1:14016/api/v1';
const identity='DEMO-A';

async function verify(){
  const password=(await readFile(access,'utf8')).trim().split('\n').at(-1);
  const login=await fetch(base+'/auth/mobile/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({identityNumber:identity,password})});
  assert.equal(login.status,200);
  const session=await login.json();
  assert.equal(session.channel,'mobile');
  const headers={Authorization:'Bearer '+session.accessToken};
  try{
    const profile=await (await fetch(base+'/auth/me',{headers})).json();
    assert.deepEqual(profile.roles,['student']);
    const ctx=await (await fetch(base+'/academic/context',{headers})).json();
    const {readContext}=await import('../../frontend-app-notika/src/modules/dashboard/academic.ts');
    const view=readContext(ctx);
    assert.equal(view.institution.name,'Colegio Ejemplo');
    assert.equal(view.term,3);
    assert.ok(view.subjects.some(s=>s.name==='Diseño Gráfico'));
    const inbox=await fetch(base+'/notifications',{headers});
    assert.equal(inbox.status,200);
    console.log('M16.01 verificada',view.institution.name,view.academicYear,view.term,view.subjects.map(s=>[s.name,s.course.grade,s.course.section]));
  }finally{
    await fetch(base+'/auth/logout',{headers,method:'POST'});
  }
}

async function start(){
  await mkdir(folder,{recursive:true});
  const mongo=spawn(process.env.M16_MONGOD || 'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe',
    ['--bind_ip','127.0.0.1','--port','27616','--dbpath',fileURLToPath(folder),'--replSet','notikaM16',
     '--wiredTigerCacheSizeGB','0.25','--logpath',fileURLToPath(new URL('mongo.log',root)),'--logappend'],
    {windowsHide:true,stdio:'ignore'});
  let app;
  const close=async()=>{await app?.close();if(mongo.exitCode===null)mongo.kill();};
  process.once('SIGINT',close);
  process.once('SIGTERM',close);
  try{
    const {MongoClient}=mongoose.mongo;
    const client=new MongoClient(uri,{serverSelectionTimeoutMS:15000});
    try{
      await client.connect();
      const admin=client.db('admin');
      assert.equal((await admin.command({serverStatus:1})).pid,mongo.pid);
      const state=await admin.command({hello:1});
      if(!state.setName)await admin.command({replSetInitiate:{_id:'notikaM16',members:[{_id:0,host}]}});
      for(let i=0;i<60;i++){
        if((await admin.command({hello:1})).isWritablePrimary)break;
        await wait(250);
      }
      const primary=await admin.command({hello:1});
      assert.ok(primary.isWritablePrimary && primary.setName==='notikaM16');
      assert.deepEqual(primary.hosts,[host]);
    }finally{await client.close();}
    app=await createApp();
    const service=app.get(DatabaseService);
    const connection=service.models.users.db;
    await connection.openUri(uri,options);
    service.ready=async()=>connection.readyState===1 && (await connection.db.command({ping:1})).ok===1;
    const data=mongoose.mongo.BSON.EJSON.deserialize(build());
    const student=data.users.find(u=>u.identityNumber===identity);
    assert.ok(student && !student.systemRole && student.active);
    for(const model of Object.values(service.models)){
      await model.createCollection();
      await model.createIndexes();
    }
    if(!await service.models.users.exists({_id:student._id,identityNumber:identity})){
      for(const model of Object.values(service.models))assert.equal(await model.countDocuments(),0);
      const password=randomBytes(10).toString('hex');
      student.passwordHash=await hashPassword(password);
      await writeFile(access,'Notika M16 · Solo datos ficticios locales\nCarnet y contraseña\n'+identity+'\n'+password+'\n',{flag:'wx',mode:0o600});
      await connection.transaction(async session=>{
        for(const [name,docs] of Object.entries(data)){
          if(docs.length)await service.models[name].insertMany(docs,{session,ordered:true});
        }
      });
    }
    await app.listen(14016,'127.0.0.1');
    console.log('Notika M16 · API local disponible en '+base);
  }catch(error){await close();throw error;}
}

try{
  if(process.argv[2]==='verify')await verify();
  else await start();
}catch(error){
  console.error('M16 local',error.name,error.code??'',error.stack?.split('\n').filter(line=>line.includes('mobile-lab.mjs:')));
  process.exitCode=1;
}
