import { isEmail } from 'class-validator';
import { mobilePattern } from '../dist/modules/users/schemas/user.schema.js';
import mongoose from 'mongoose';
import { input, password as hidden } from '@inquirer/prompts';
import { registerModels } from '../dist/database/models.js';
import { hashPassword } from '../dist/modules/auth/password.js';
import { allowed } from './dev-data.mjs';

class SetupError extends Error {}
const ownerExists = 'Ya existe un administrador propietario, incluso si está inactivo. No se creó otra cuenta.';
const identityTaken = 'Ese CI ya está registrado en otra cuenta.';
const identityHint = 'Ingresa el número de CI y, si corresponde, su complemento separado por un guion.';
const cleanIdentity = value => value?.trim().toUpperCase().replace(/\s*-\s*/g, '-') ?? '';
const validIdentity = value => value.length <= 100 && /^[0-9]+(?:-[0-9A-Z]+)?$/.test(value);
const usernameTaken = 'Ese nombre de usuario ya está registrado.';
const validPassword = value => typeof value === 'string' && /\S/u.test(value) &&
  [...value].length >= 15 && [...value].length <= 128;

const cleanName = value => value?.trim().replace(/\s+/gu, ' ') || '';
const cleanPhone = value => value?.trim().replace(/[ -]/g, '') || '';

export function ownerProfile(values) {
  const firstName = cleanName(values.firstName);
  const paternalSurname = cleanName(values.paternalSurname);
  const maternalSurname = cleanName(values.maternalSurname);
  const mobilePhone = cleanPhone(values.mobilePhone);
  const email = values.email?.trim() || '';
  if (!firstName) throw new SetupError('El nombre es obligatorio.');
  if (!paternalSurname) throw new SetupError('El apellido paterno es obligatorio.');
  if (values.mobilePhone?.trim() && !mobilePattern.test(mobilePhone)) throw new SetupError('Número de celular inválido.');
  if (email && !isEmail(email)) throw new SetupError('Correo electrónico inválido.');
  return {
    firstName, paternalSurname,
    ...(maternalSurname && { maternalSurname }),
    ...(mobilePhone && { mobilePhone }),
    ...(email && { email }),
    displayName: [firstName, paternalSurname, maternalSurname].filter(Boolean).join(' '),
  };
}

async function ask() {
  const firstName = await input({ message: 'Nombre(s)', required: true });
  const paternalSurname = await input({ message: 'Apellido paterno', required: true });
  const maternalSurname = await input({ message: 'Apellido materno (opcional)' });
  const identityNumber = await input({
    message: 'Carnet de identidad (CI)', required: true,
    validate: value => validIdentity(cleanIdentity(value)) || identityHint,
  });
  const mobilePhone = await input({
    message: 'Número de celular (opcional)',
    validate: value => !value.trim() || mobilePattern.test(cleanPhone(value)) || 'Usa de 7 a 15 dígitos y un prefijo internacional opcional.',
  });
  const email = await input({
    message: 'Correo electrónico (opcional)',
    validate: value => !value.trim() || isEmail(value.trim()) || 'Revisa el correo electrónico.',
  });
  const username = await input({ message: 'Nombre de usuario', required: true });
  const password = await hidden({
    message: 'Contraseña (15 a 128 caracteres)', mask: false,
    validate: value => validPassword(value) || 'Usa entre 15 y 128 caracteres, con al menos uno distinto de un espacio.',
  });
  const confirmation = await hidden({ message: 'Confirmar contraseña', mask: false });
  return { firstName, paternalSurname, maternalSurname, identityNumber, mobilePhone, email, username, password, confirmation };
}

export async function createOwner(users, prompt = ask) {
  if (await users.exists({ systemRole: 'owner' })) throw new SetupError(ownerExists);
  const values = await prompt();
  const profile = ownerProfile(values);
  const identityNumber = cleanIdentity(values.identityNumber);
  if (!validIdentity(identityNumber)) throw new SetupError(identityHint);
  const username = values.username.trim();
  if (!username || [...username].length > 100) throw new SetupError('Usa un usuario de 1 a 100 caracteres.');
  if (!validPassword(values.password)) throw new SetupError('Contraseña inválida. Usa entre 15 y 128 caracteres.');
  if (values.password !== values.confirmation) throw new SetupError('Las contraseñas no coinciden.');
  if (await users.exists({ username })) throw new SetupError(usernameTaken);
  if (await users.exists({ identityNumber })) throw new SetupError(identityTaken);
  const passwordHash = await hashPassword(values.password);
  // The unique indexes must exist before inserting, including on an empty database.
  await users.createIndexes();
  try {
    await users.create({
      profile, identityNumber, username, passwordHash, systemRole: 'owner',
      active: true, preferences: { theme: 'system' },
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    if (error.keyPattern?.systemRole) throw new SetupError(ownerExists);
    if (error.keyPattern?.identityNumber) throw new SetupError(identityTaken);
    if (error.keyPattern?.username) throw new SetupError(usernameTaken);
    throw error;
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 2)
    throw new SetupError('Ejecuta pnpm admin:create en una terminal interactiva, sin argumentos.');
  process.loadEnvFile();
  if (!allowed(process.env)) throw new SetupError('Destino no autorizado. Este comando solo admite notika_dev.');
  const connection = mongoose.createConnection();
  try {
    const { users } = registerModels(connection);
    await connection.openUri(process.env.MONGODB_URI, {
      dbName: 'notika_dev', autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 8000,
    });
    console.log('Notika · Primer administrador de notika_dev. Ctrl+C para cancelar.');
    await createOwner(users);
    console.log('Administrador creado. Ya puedes iniciar sesión en el panel web.');
  } finally {
    await connection.destroy();
  }
}

if (import.meta.main) {
  main().catch(error => {
    if (error.name === 'ExitPromptError') console.error('Creación cancelada.');
    else if (error instanceof SetupError) console.error(error.message);
    else console.error('No se pudo confirmar la creación. Revisa la configuración, la conexión y los índices de usuarios.');
    process.exitCode = 1;
  });
}
