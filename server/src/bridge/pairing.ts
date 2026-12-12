import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database } from 'node:sqlite';
import { withTransaction } from '../db/transaction.ts';

// The pairing between this library and one PostShelf Bridge extension, kept in `settings`. The dashboard shows the code;
// the user pastes it into the extension, which sends it with every connection. The first extension that pairs with a
// code is the only one it lets in (trust on first use), until the user makes a new code.

const TOKEN_KEY = 'bridge.token';
const ORIGIN_KEY = 'bridge.extensionOrigin';
const ACCOUNT_KEY = 'ig.account';

/** A Chrome extension's origin: its id is 32 letters from a to p. */
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

export type PairingCheck = 'ok' | 'bad_token' | 'bad_origin' | 'other_extension';

const read = (db: Database, key: string): string | null =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
/** Stores `value` unless the key already has one (another request may have stored it a moment ago). */
const insert = (db: Database, key: string, value: string): void => {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(key, value);
};
const upsert = (db: Database, key: string, value: string): void => {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
};

const newCode = (): string => randomBytes(16).toString('base64url');

/** Compares two secrets in constant time; hashing first makes their lengths equal. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** The pairing code, made the first time it is asked for. */
export function getPairingCode(db: Database): string {
  const existing = read(db, TOKEN_KEY);
  if (existing !== null) return existing;
  insert(db, TOKEN_KEY, newCode());
  return read(db, TOKEN_KEY) as string;
}

/** Replaces the code and forgets the paired extension: the next extension to bring the new code pairs. */
export function regeneratePairingCode(db: Database): string {
  const code = newCode();
  withTransaction(db, () => {
    upsert(db, TOKEN_KEY, code);
    db.prepare('DELETE FROM settings WHERE key = ?').run(ORIGIN_KEY);
  });
  return code;
}

/** The origin of the extension paired with the current code, or null before one pairs. */
export function getPairedOrigin(db: Database): string | null {
  return read(db, ORIGIN_KEY);
}

/** Whether `token` is the current pairing code (false while none has been made). Pins nothing. */
export function isPairingCode(db: Database, token: string): boolean {
  const expected = read(db, TOKEN_KEY);
  return expected !== null && typeof token === 'string' && sameSecret(token, expected);
}

/**
 * Whether a request may use the bridge: the code must be right, the origin must be a Chrome extension's, and it must
 * be the extension that paired first with this code. The first `ok` records that extension.
 */
export function checkPairing(db: Database, token: string, origin: string): PairingCheck {
  if (!isPairingCode(db, token)) return 'bad_token';
  if (typeof origin !== 'string' || !EXTENSION_ORIGIN.test(origin)) return 'bad_origin';
  // Read first, so that a paired extension's requests never write.
  if (read(db, ORIGIN_KEY) === null) insert(db, ORIGIN_KEY, origin);
  return read(db, ORIGIN_KEY) === origin ? 'ok' : 'other_extension';
}

/** The Instagram account (`ds_user_id`) this library is linked to, or null before the first answer reported one. */
export function getBoundAccount(db: Database): string | null {
  return read(db, ACCOUNT_KEY);
}

/** Links the library to `igUserId`. The hub calls it once, with the first account an answer reports (P4). */
export function bindAccount(db: Database, igUserId: string): void {
  upsert(db, ACCOUNT_KEY, igUserId);
}
