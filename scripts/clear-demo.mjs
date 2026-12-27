import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { batch, withDev } from './dev-data.mjs';

class Blocked extends Error {}

export async function preview(db, data, session) {
  if (db.databaseName !== 'notika_dev') throw new Blocked('Destino incorrecto.');
  const users = new Set(data.users.map(row => String(row._id)));
  const hash = createHash('sha256');
  const ids = {};
  let total = 0;
  for (const [name, fixtures] of Object.entries(data)) {
    const expected = new Set(fixtures.map(row => String(row._id)));
    ids[name] = [];
    hash.update(name);
    for await (const row of db.collection(name).find({}, {session}).sort({_id:1})) {
      const fixture = row.fixtureBatch === batch && expected.has(String(row._id));
      const event = name === 'auditEvents' && !('fixtureBatch' in row) && users.has(String(row.actorUserId));
      if (!fixture && !event) throw new Blocked('Hay datos ajenos al lote de prueba en ' + name + '. Limpieza bloqueada.');
      hash.update(JSON.stringify(row));
      ids[name].push(row._id);
      total++;
    }
  }
  return {total, ids, fingerprint:hash.digest('hex')};
}

export async function clearDemo(connection, data, before, answer) {
  if (!before.total || answer !== 'VACIAR notika_dev ' + before.total) return false;
  await connection.transaction(async session => {
    const current = await preview(connection.db, data, session);
    if (current.fingerprint !== before.fingerprint || current.total !== before.total)
      throw new Blocked('Los datos cambiaron. Revisa el resumen de nuevo.');
    for (const [name, ids] of Object.entries(current.ids)) {
      if (!ids.length) continue;
      const result = await connection.db.collection(name).deleteMany({_id:{$in:ids}}, {session});
      if (result.deletedCount !== ids.length) throw new Blocked('Recuento inesperado. Se revierte la limpieza.');
    }
  }, {readConcern:{level:'snapshot'},writeConcern:{w:'majority'}});
  return true;
}

async function main(connection, data) {
  const before = await preview(connection.db, data);
  console.log('notika_dev · Documentos de demostración y auditoría de estas cuentas');
  console.table(Object.fromEntries(Object.entries(before.ids).map(([name, ids]) => [name,ids.length])));
  console.log('Total:',before.total);
  if (!before.total || process.argv.includes('--preview')) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 2)
    throw new Blocked('Usa una terminal interactiva sin argumentos.');
  console.log('Se borrarán los documentos indicados, incluidas las cuentas y sus modificaciones. Se conservarán las colecciones e índices.');
  const rl = createInterface({input:process.stdin,output:process.stdout});
  let answer;
  try { answer = await rl.question('Escribe VACIAR notika_dev ' + before.total + ' para confirmar o pulsa Enter para cancelar: '); }
  finally { rl.close(); }
  if (!await clearDemo(connection,data,before,answer)) return console.log('Cancelado. Sin cambios.');
  const after = await preview(connection.db,data);
  if (after.total) throw new Blocked('Quedan documentos. Detén las escrituras y revisa el estado antes de continuar.');
  console.log('Limpieza verificada. Quedan 0 documentos. Ejecuta pnpm admin:create.');
}

if (import.meta.main) withDev(main).catch(error=>{
  console.error(error instanceof Blocked ? error.message : 'No se pudo verificar el resultado. Comprueba el estado con pnpm db:clear-demo --preview.');
  process.exitCode=1;
});
