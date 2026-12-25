import { randomBytes, type ScryptOptions, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * scrypt with N = 2^17, r = 8 and p = 1, which takes 128 MiB and a few tenths of a second for each
 * guess. The numbers are kept with each hash, so that they can be raised without a new password.
 */
const cost = { n: 2 ** 17, r: 8, p: 1 };
const keyLength = 32;

const hex = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
export const passwordHash = z.object({
  algorithm: z.literal('scrypt'),
  // Within bounds, so that a damaged file cannot ask for all the memory there is.
  n: z.union([z.literal(2 ** 17), z.literal(2 ** 18), z.literal(2 ** 19)]),
  r: z.literal(8),
  p: z.int().min(1).max(4),
  salt: hex(16),
  key: hex(keyLength),
});
export type PasswordHash = z.infer<typeof passwordHash>;

export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, cost);
  return {
    algorithm: 'scrypt',
    n: cost.n as PasswordHash['n'],
    r: cost.r as PasswordHash['r'],
    p: cost.p,
    salt: salt.toString('hex'),
    key: key.toString('hex'),
  };
}

export async function isPassword(password: string, hash: PasswordHash): Promise<boolean> {
  const key = await derive(password, Buffer.from(hash.salt, 'hex'), hash);
  return timingSafeEqual(key, Buffer.from(hash.key, 'hex'));
}

let last: Promise<unknown> = Promise.resolve();

/** One at a time, so that many attempts at once cannot use up the memory. */
function derive(password: string, salt: Buffer, { n, r, p }: typeof cost): Promise<Buffer> {
  const options: ScryptOptions = { N: n, r, p, maxmem: 2 * 128 * n * r };
  // The same letters can be sent in several forms: "é" by a Mac and by Windows, for example.
  const text = password.normalize('NFKC');
  const turn = last.then(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        scrypt(text, salt, keyLength, options, (error, key) =>
          error ? reject(error) : resolve(key),
        );
      }),
  );
  last = turn.catch(() => {});
  return turn;
}
