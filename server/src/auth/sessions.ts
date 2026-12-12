import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'node:sqlite';

// Sessions (A6). The browser's cookie holds a random token; only its SHA-256 is stored, in `auth_sessions`, so the
// database alone opens nothing. A session is dead once `now >= expires_at` (its absolute limit, fixed when it is made)
// or once it has been idle for the lock-after's idle limit; a dead row is deleted when it is met. Times are epoch ms.
// The idle test takes the distance either way: after the clock goes back by the idle limit or more, a session made or
// touched in the later time is dead too, instead of living until the clock catches up with it.

/** 32 random bytes in base64url. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const newToken = (): string => randomBytes(32).toString('base64url');

/** Whether `token` could be one of ours: anything else is refused before the database is read. */
export const isTokenShape = (token: unknown): token is string => typeof token === 'string' && TOKEN_SHAPE.test(token);

export const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

export function insertSession(db: Database, tokenHash: string, now: number, absoluteMs: number): void {
  db.prepare('INSERT INTO auth_sessions (token_hash, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    now,
    now,
    now + absoluteMs,
  );
}

/** Whether the session is live. A dead one is deleted. */
export function isLiveSession(db: Database, tokenHash: string, now: number, idleMs: number): boolean {
  const row = db.prepare('SELECT last_active_at, expires_at FROM auth_sessions WHERE token_hash = ?').get(tokenHash) as
    | { last_active_at: number; expires_at: number }
    | undefined;
  if (row === undefined) return false;
  if (now < row.expires_at && Math.abs(now - row.last_active_at) < idleMs) return true;
  deleteSession(db, tokenHash);
  return false;
}

/** Moves a live session's idle time to `now`; its absolute limit stays. A dead session stays dead. */
export function touchSession(db: Database, tokenHash: string, now: number, idleMs: number): void {
  db.prepare(
    'UPDATE auth_sessions SET last_active_at = ? ' +
      'WHERE token_hash = ? AND ? < expires_at AND abs(? - last_active_at) < ?',
  ).run(now, tokenHash, now, now, idleMs);
}

export function deleteSession(db: Database, tokenHash: string): void {
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteAllSessions(db: Database): void {
  db.prepare('DELETE FROM auth_sessions').run();
}

/** Deletes every dead session. */
export function pruneSessions(db: Database, now: number, idleMs: number): void {
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ? OR abs(? - last_active_at) >= ?').run(now, now, idleMs);
}
