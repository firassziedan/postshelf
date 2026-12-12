import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizePassword } from '../../../shared/passwordPolicy.ts';

// Password hashing (A3): Argon2id from node:crypto with RFC 9106's second recommended parameters, kept as a PHC string,
// `$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>` (base64 without padding). Always the async argon2: the sync one would
// hold up every other request for as long as a hash takes. Every password is NFKC-normalized first (A4).

/** Memory in KiB. */
const CURRENT = { memory: 65536, passes: 3, parallelism: 4 };
const SALT_BYTES = 16;
const TAG_BYTES = 32;

/**
 * The most a stored string may ask for (1 GiB, 10 passes, 16 lanes) and the least (Argon2's own minimum memory, a salt
 * of 8 bytes, a tag of 16): a string outside these verifies false without running.
 */
const MAX = { memory: 1024 * 1024, passes: 10, parallelism: 16, salt: 64, tag: 64 };
const MIN = { salt: 8, tag: 16 };

const PHC = /^\$argon2id\$v=19\$m=([1-9]\d{0,9}),t=([1-9]\d{0,9}),p=([1-9]\d{0,9})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

type Params = { memory: number; passes: number; parallelism: number };
type Parsed = Params & { salt: Buffer; hash: Buffer };

const toB64 = (bytes: Buffer): string => bytes.toString('base64').replace(/=+$/, '');
/** The bytes of unpadded base64, or null when `text` is not the canonical encoding of any. */
function fromB64(text: string): Buffer | null {
  const bytes = Buffer.from(text, 'base64');
  return toB64(bytes) === text ? bytes : null;
}

function parse(phc: string): Parsed | null {
  const match = typeof phc === 'string' ? PHC.exec(phc) : null;
  if (match === null) return null;
  const [memory, passes, parallelism] = [match[1], match[2], match[3]].map(Number);
  const salt = fromB64(match[4]);
  const hash = fromB64(match[5]);
  if (salt === null || hash === null) return null;
  const inBounds =
    memory <= MAX.memory &&
    memory >= 8 * parallelism &&
    passes <= MAX.passes &&
    parallelism <= MAX.parallelism &&
    salt.length >= MIN.salt &&
    salt.length <= MAX.salt &&
    hash.length >= MIN.tag &&
    hash.length <= MAX.tag;
  return inBounds ? { memory, passes, parallelism, salt, hash } : null;
}

function derive(raw: string, salt: Buffer, params: Params, tagLength: number): Promise<Buffer> {
  const { memory, passes, parallelism } = params;
  return new Promise((resolve, reject) => {
    const message = Buffer.from(normalizePassword(raw), 'utf8');
    argon2('argon2id', { message, nonce: salt, memory, passes, parallelism, tagLength }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** A PHC string for `raw` with the current parameters and a fresh random salt. */
export async function hashPassword(raw: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(raw, salt, CURRENT, TAG_BYTES);
  const { memory, passes, parallelism } = CURRENT;
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${toB64(salt)}$${toB64(hash)}`;
}

/**
 * Whether `raw` is the password `phc` was made from: recomputed with the string's own parameters and compared in
 * constant time. A malformed or out-of-bounds string is false; this never throws.
 */
export async function verifyPassword(raw: string, phc: string): Promise<boolean> {
  const parsed = parse(phc);
  if (parsed === null) return false;
  try {
    return timingSafeEqual(await derive(raw, parsed.salt, parsed, parsed.hash.length), parsed.hash);
  } catch {
    return false;
  }
}

/** Whether `phc` was made with other parameters than the current ones (or is not one of ours at all). */
export function needsRehash(phc: string): boolean {
  const parsed = parse(phc);
  return (
    parsed === null ||
    parsed.memory !== CURRENT.memory ||
    parsed.passes !== CURRENT.passes ||
    parsed.parallelism !== CURRENT.parallelism ||
    parsed.salt.length !== SALT_BYTES ||
    parsed.hash.length !== TAG_BYTES
  );
}
