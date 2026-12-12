import { randomBytes } from 'node:crypto';
import type { Database } from 'node:sqlite';
import {
  MAX_PASSKEYS,
  PASSKEY_ALGORITHMS,
  PASSKEY_RP_ID,
  PASSKEY_RP_NAME,
  PASSKEY_TIMEOUT_MS,
} from '../../../shared/passkey.ts';
import type {
  PasskeyAssertion,
  PasskeyInfo,
  PasskeyLoginOptions,
  PasskeyRegisterOptions,
  PasskeyRegistration,
} from '../../../shared/passkey.ts';
import type { Clock } from '../instagram/clock.ts';
import { toB64url, verifyAssertion, verifyRegistration } from './webauthn.ts';

// Passkeys (shared/passkey.ts): stored in `auth_passkeys`, and the challenges of the ceremonies under way, kept in
// memory only, each good for one try and PASSKEY_TIMEOUT_MS at most. A sign-in's challenge is anyone's on this computer (the
// route is public); a new passkey's is bound to the session that asked for it with the password.

const USER_ID_KEY = 'auth.passkeyUserId';
/** The most challenges of each kind kept at once: a new one past that drops the oldest, so asking for many holds no memory. */
const MAX_CHALLENGES = 16;

type Row = {
  id: string;
  name: string;
  public_key: Uint8Array;
  algorithm: number;
  sign_count: number;
  transports: string;
  created_at: number;
  last_used_at: number | null;
};

const info = (row: Row): PasskeyInfo => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

const transportsOf = (row: Pick<Row, 'transports'>): string[] => {
  try {
    const parsed: unknown = JSON.parse(row.transports);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
};

const rows = (db: Database): Row[] => db.prepare('SELECT * FROM auth_passkeys ORDER BY created_at, id').all() as Row[];

export const countPasskeys = (db: Database): number =>
  (db.prepare('SELECT count(*) AS n FROM auth_passkeys').get() as { n: number }).n;

export const listPasskeys = (db: Database): PasskeyInfo[] => rows(db).map(info);

export function deleteAllPasskeys(db: Database): void {
  db.prepare('DELETE FROM auth_passkeys').run();
}

/** Deletes one passkey; whether there was one. */
export const deletePasskey = (db: Database, id: string): boolean =>
  Number(db.prepare('DELETE FROM auth_passkeys WHERE id = ?').run(id).changes) > 0;

/** The WebAuthn user handle of this dashboard's one user: random, made the first time a passkey is added. */
function userId(db: Database): string {
  const stored = (db.prepare('SELECT value FROM settings WHERE key = ?').get(USER_ID_KEY) as { value: string } | undefined)
    ?.value;
  if (stored !== undefined) return stored;
  const made = toB64url(randomBytes(16));
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(USER_ID_KEY, made);
  return made;
}

type Challenge = { kind: 'login' } | { kind: 'register'; tokenHash: string };

/** The challenges of ceremonies under way, by their base64url, each with when it stops counting. */
export function createChallenges(clock: Pick<Clock, 'now'>) {
  const open = new Map<string, Challenge & { expiresAt: number }>();
  return {
    issue(challenge: Challenge): string {
      const now = clock.now();
      for (const [key, entry] of open) if (entry.expiresAt <= now) open.delete(key);
      // Each kind makes room among its own: asking for sign-ins (anyone on this computer may) never drops a new passkey's.
      const same = [...open].filter(([, entry]) => entry.kind === challenge.kind).map(([key]) => key);
      for (const key of same.slice(0, Math.max(0, same.length - MAX_CHALLENGES + 1))) open.delete(key);
      const value = toB64url(randomBytes(32));
      open.set(value, { ...challenge, expiresAt: now + PASSKEY_TIMEOUT_MS });
      return value;
    },
    /**
     * Takes the challenge a ceremony's client data names: it counts once, whatever the outcome. The one it was, when it
     * was still open and of `kind`; otherwise null.
     */
    take(clientDataJSON: string, kind: Challenge['kind']): (Challenge & { value: string }) | null {
      let named: unknown;
      try {
        named = (JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown }).challenge;
      } catch {
        return null;
      }
      if (typeof named !== 'string') return null;
      const entry = open.get(named);
      open.delete(named);
      if (entry === undefined || entry.expiresAt <= clock.now() || entry.kind !== kind) return null;
      return { ...entry, value: named };
    },
    /** Drops every challenge: the lock went off, or every session ended. */
    clear(): void {
      open.clear();
    },
  };
}
export type Challenges = ReturnType<typeof createChallenges>;

const descriptors = (db: Database) => rows(db).map((row) => ({ id: row.id, transports: transportsOf(row) }));

export function loginOptions(db: Database, challenges: Challenges): PasskeyLoginOptions {
  return {
    challenge: challenges.issue({ kind: 'login' }),
    rpId: PASSKEY_RP_ID,
    timeout: PASSKEY_TIMEOUT_MS,
    allowCredentials: descriptors(db),
  };
}

export function registerOptions(db: Database, challenges: Challenges, tokenHash: string): PasskeyRegisterOptions {
  return {
    challenge: challenges.issue({ kind: 'register', tokenHash }),
    rp: { id: PASSKEY_RP_ID, name: PASSKEY_RP_NAME },
    user: { id: userId(db), name: PASSKEY_RP_NAME, displayName: PASSKEY_RP_NAME },
    pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
    timeout: PASSKEY_TIMEOUT_MS,
    excludeCredentials: descriptors(db),
  };
}

/** Checks a sign-in against its stored passkey; on success records the counter and when it was used. */
export function checkAssertion(
  db: Database,
  assertion: PasskeyAssertion,
  challenge: string,
  origins: readonly string[],
  now: number,
): boolean {
  const row = db.prepare('SELECT * FROM auth_passkeys WHERE id = ?').get(assertion.id) as Row | undefined;
  if (row === undefined) return false;
  const stored = { publicKey: Buffer.from(row.public_key), algorithm: row.algorithm, signCount: row.sign_count };
  const verified = verifyAssertion(assertion, stored, { challenge, origins });
  if (!verified.ok) return false;
  db.prepare('UPDATE auth_passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?').run(verified.signCount, now, row.id);
  return true;
}

/** Checks a new passkey and keeps it: what Settings lists for it, or null when it is refused (or already kept). */
export function addPasskey(
  db: Database,
  registration: PasskeyRegistration,
  challenge: string,
  origins: readonly string[],
  now: number,
): PasskeyInfo | null {
  const verified = verifyRegistration(registration, { challenge, origins });
  if (!verified.ok) return null;
  const name = registration.name.trim() || 'Passkey';
  const transports = JSON.stringify(registration.transports.filter((t) => typeof t === 'string').slice(0, 8));
  const inserted = db
    .prepare(
      'INSERT INTO auth_passkeys (id, name, public_key, algorithm, sign_count, transports, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
    )
    .run(verified.id, name, verified.publicKey, verified.algorithm, verified.signCount, transports, now);
  if (Number(inserted.changes) === 0) return null;
  return { id: verified.id, name, createdAt: now, lastUsedAt: null };
}

export const passkeysFull = (db: Database): boolean => countPasskeys(db) >= MAX_PASSKEYS;
