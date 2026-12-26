import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { withDev, batch } from './dev-data.mjs';
import { hashPassword } from '../dist/modules/auth/password.js';

if (!process.stdout.isTTY || !process.stdin.isTTY) throw new Error('Se requiere una terminal local interactiva.');
await withDev(async(c,data)=>{
  const accounts=[];
  for (const user of data.users.slice(0,2)) {
    const password=randomBytes(20).toString('base64url');
    accounts.push({user,password,passwordHash:await hashPassword(password)});
  }
  await c.transaction(async session=>{
    for(const {user,passwordHash} of accounts){
      const result=await c.models.users.updateOne(
        {_id:user._id,username:user.username,active:true,fixtureBatch:batch,passwordHash:{$exists:false}},
        {$set:{passwordHash}},{session,runValidators:true});
      assert.equal(result.matchedCount,1);
    }
  });
  console.log('Credenciales ficticias de desarrollo. Guarda las claves en privado y limpia la terminal.');
  for (const {user,password} of accounts) console.log(user.username,password);
}).catch(()=>{ console.error('No se activaron las cuentas. Verifica conexión y si ya están activas.'); process.exitCode=1; });
