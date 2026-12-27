import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {createApp} from '../dist/main.js';
import {DatabaseService} from '../dist/database/database.service.js';
import {AuthService} from '../dist/modules/auth/auth.service.js';

test('institution HTTP contract enforces the owner role, field limits, defaults and audit',async t=>{
  const app = await createApp();
  t.after(()=>app.close());
  const db = app.get(DatabaseService);
  const { institutions, auditEvents } = db.models;
  const saved=[], events=[];
  const session=new (class TestSession {})();
  db.transaction=work=>work(session);
  institutions.collection.createIndex=async()=>{};
  institutions.collection.insertOne=async (doc,opts)=>{
    assert.equal(opts.session,session);
    saved.push(doc);
    return {acknowledged:true,insertedId:doc._id};
  };
  auditEvents.collection.insertOne=async (doc,opts)=>{
    assert.equal(opts.session,session);
    events.push(doc);
    return {acknowledged:true,insertedId:doc._id};
  };
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/institutions';
  const headers={'Content-Type':'application/json','X-Notika-Client':'web',Cookie:'notika_web=unit'};
  const send=(body,extra={},method='POST',suffix='')=>fetch(url+suffix,{
    method,headers:{...headers,...extra},body:JSON.stringify(body),
  });
  const minimal={name:' Ejemplo '};
  assert.equal((await send(minimal)).status,401);
  assert.equal((await send(minimal,{'X-Notika-Client':''})).status,403);
  assert.equal((await send(minimal,{Origin:'https://invalid.example'})).status,403);
  let role='assistant';
  app.get(AuthService).authenticate=async()=>({
    user:{_id:new mongoose.Types.ObjectId(),session:{channel:role==='student'?'mobile':'web'}},
    scope:{systemRole:role==='student'?undefined:role},
  });
  assert.equal((await send(minimal)).status,403);
  role='student';
  assert.equal((await send(minimal)).status,403);
  assert.equal((await fetch(url,{headers})).status,403);
  role='owner';
  for(const bad of [{name:'  '},{name:'x'.repeat(121)},{sie:'1'.repeat(33)},{active:'false'},
    {town:'x'.repeat(91)},{address:'x'.repeat(181)},{logo:'data:image/png;base64,YQ=='},
    {department:'Otro'},{settings:{}},{courses:1},{revision:2},{sie:null}]) {
    assert.equal((await send({...minimal,...bad})).status,400,JSON.stringify(bad));
  }
  assert.equal(saved.length,0);
  const result=await send(minimal);
  assert.equal(result.status,201);
  const item=await result.json();
  assert.equal(item.name,'Ejemplo');
  assert.equal(item.active,true);
  assert.equal(item.academicYear,null);
  assert.equal(item.revision,1);
  assert.equal(saved[0].settings.automationEnabled,false);
  assert.equal(saved[0].settings.timeZone,'America/La_Paz');
  assert.equal(saved[0].settings.reviewTime,'20:00');
  assert.equal(saved[0].sie,undefined);
  assert.equal(events[0].action,'institution.create');
  assert.equal(String(events[0].institutionId),item.id);
  const full=await send({...minimal,sie:' 00ab ',active:false,town:' Sacaba ',address:' Calle ',department:'Cochabamba',
    logo:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRzQAAAAASUVORK5CYII='});
  assert.equal(full.status,201);
  assert.equal((await full.json()).sie,'00AB');
  assert.equal(saved[1].active,false);
  assert.equal(saved[1].town,'Sacaba');
  assert.equal((await send(minimal,{},'PUT','/'+item.id)).status,400);
  assert.equal((await send({...minimal,revision:1}, {},'PUT','/'+item.id)).status,400);
  assert.equal((await fetch(url+'/bad',{headers})).status,400);
});

