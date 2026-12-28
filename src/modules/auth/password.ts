import { HttpException } from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Each derivation uses about 128 MiB, including administrative account creation.
let pending=0;
async function derive(password: string, salt: string) {
  if (pending>=2) throw new HttpException('Too many requests',429);
  pending++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 ** 2 },
        (error, value) => error ? reject(error) : resolve(value));
    });
  } finally { pending--; }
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
