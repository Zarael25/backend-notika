import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 },
      (error, value) => error ? reject(error) : resolve(value));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return ['scrypt-v1', salt, (await derive(password, salt)).toString('hex')].join(':');
}

export async function matchesPassword(password: string, hash?: string) {
  const match = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(hash ?? '');
  const actual = await derive(password, match?.[1] ?? '0'.repeat(32));
  return !!match && timingSafeEqual(actual, Buffer.from(match[2], 'hex'));
}
