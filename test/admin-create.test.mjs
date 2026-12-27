import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { createOwner, ownerProfile } from '../scripts/admin-create.mjs';
import { registerModels } from '../dist/database/models.js';
import { matchesPassword } from '../dist/modules/auth/password.js';

function form() {
  const password = randomBytes(24).toString('hex');
  return { firstName: ' Ana   María ', paternalSurname: ' Pérez ', maternalSurname: ' Ríos ',
    identityNumber: ' 000001 - 1a ', mobilePhone: '+591 7000-0000', email: ' docente@example.org ', username: ' docente ', password, confirmation: password };
}

test('a global owner can sign in without membership, institution or plain-text password', async t => {
  const connection = mongoose.createConnection();
  t.after(() => connection.destroy());
  const { users } = registerModels(connection);
  const indexes = [];
  let saved;
  users.exists = async () => null;
  users.collection.createIndex = async (key,options) => { indexes.push({key,options}); };
  users.collection.insertOne = async doc => {
    assert.ok(indexes.some(({key,options}) => key.systemRole === 1 && options.unique &&
      options.partialFilterExpression.systemRole === 'owner'));
    assert.ok(indexes.some(({key,options}) => key.identityNumber === 1 && options.unique));
    assert.ok(indexes.some(({key,options}) => key.username === 1 && options.unique));
    saved = doc;
    return { acknowledged:true, insertedId:doc._id };
  };
  const values = form();
  await createOwner(users, async () => values);
  assert.deepEqual(Object.keys(saved).sort(), ['_id','active','identityNumber','passwordHash','preferences','profile','systemRole','username']);
  assert.equal(saved.identityNumber,'000001-1A');
  assert.equal(saved.username,'docente');
  assert.deepEqual(saved.profile, {
    firstName:'Ana María', paternalSurname:'Pérez', maternalSurname:'Ríos',
    displayName:'Ana María Pérez Ríos', mobilePhone:'+59170000000', email:'docente@example.org',
  });
  assert.equal(saved.systemRole,'owner');
  assert.equal(saved.preferences.theme,'system');
  assert.equal(saved.active,true);
  assert.ok(await matchesPassword(values.password,saved.passwordHash));
});

test('existing owner blocks creation before prompting regardless of active flag',async()=>{
  const users = {exists:async filter=>{
    assert.deepEqual(filter,{systemRole:'owner'});
    return {_id:1};
  }};
  await assert.rejects(createOwner(users,()=>assert.fail('unexpected prompt')), /Ya existe/);
});

test('invalid fields, confirmation and occupied username cannot write',async()=>{
  const users={exists:async q=>q.username==='taken'};
  for (const [patch,expected] of [
    [{firstName:'  '},/nombre/],[{paternalSurname:' '},/apellido paterno/],
    [{email:'correo-invalido'},/Correo/],[{mobilePhone:'123ABC'},/celular/],[{mobilePhone:'---'},/celular/],[{username:' '},/usuario/],
    [{username:'a'.repeat(101)},/usuario/],[{password:'short'},/inválida/],
    [{password:' '.repeat(20)},/inválida/],[{password:'x'.repeat(129)},/inválida/],
    [{confirmation:'other'},/no coinciden/],[{username:'taken'},/registrado/],
  ]) await assert.rejects(createOwner(users,async()=>({...form(),...patch})),expected);
});

test('concurrent owner insertion reports conflict without retry or overwrite',async()=>{
  let inserts=0;
  const users={exists:async()=>null,createIndexes:async()=>{},create:async()=>{
    inserts++;
    throw Object.assign(new Error(),{code:11000,keyPattern:{systemRole:1}});
  }};
  await assert.rejects(createOwner(users,form),/Ya existe/);
  assert.equal(inserts,1);
});

test('optional contact details and second surname can be omitted',()=>{
  assert.deepEqual(ownerProfile({firstName:'Ana',paternalSurname:'Pérez',maternalSurname:' ',email:'',mobilePhone:''}),
    {firstName:'Ana',paternalSurname:'Pérez',displayName:'Ana Pérez'});
});

test('user model excludes contacts by default and validates them independently',async t=>{
  const connection = mongoose.createConnection();
  t.after(()=>connection.destroy());
  const { users } = registerModels(connection);
  for (const field of ['email','mobilePhone']) {
    assert.equal(users.schema.path('profile.'+field).options.select, false);
    const doc = new users({profile:{displayName:'Ana Pérez',[field]:'invalid'},username:'test',
      systemRole:'owner',active:true,preferences:{theme:'system'}});
    await assert.rejects(doc.validate(),error=>Boolean(error.errors['profile.'+field]));
  }
});

test('owner CI must be present, valid and unique across accounts',async()=>{
  const users={exists:async query=>query.identityNumber==='000001-1A'};
  for (const identityNumber of [undefined, ' ', 'ABC', '123-', '1--A', '1'.repeat(101)]) {
    await assert.rejects(createOwner(users,()=>({...form(),identityNumber})),/número de CI/);
  }
  await assert.rejects(createOwner(users,form),/CI ya está registrado/);
});
