import type { Database } from 'node:sqlite';
import type { IgRequestEntry, Lane } from '../../../shared/instagram.ts';

// The activity log of every request sent to Instagram (`ig_requests`). It is what the budgets count, so a restart
// cannot reset them (P5). It holds time, lane, kind, status, outcome and duration only, never a path or a body.

/** Records one request that was sent (or may have been). */
export function logRequest(db: Database, entry: IgRequestEntry): void {
  db.prepare('INSERT INTO ig_requests (at, lane, kind, status, outcome, ms) VALUES (?, ?, ?, ?, ?, ?)').run(
    entry.at,
    entry.lane,
    entry.kind,
    entry.status,
    entry.outcome,
    entry.ms,
  );
}

/**
 * How many requests of `lane` were sent strictly after `sinceMs`. A rolling window is `countSince(db, lane, now − span)`,
 * so a row leaves the window exactly `span` after it was sent.
 */
export function countSince(db: Database, lane: Lane, sinceMs: number): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM ig_requests WHERE lane = ? AND at > ?').get(lane, sinceMs) as {
    n: number;
  };
  return row.n;
}

/** When the oldest request of `lane` sent strictly after `sinceMs` was sent, or null when there is none. */
export function oldestSince(db: Database, lane: Lane, sinceMs: number): number | null {
  const row = db.prepare('SELECT MIN(at) AS at FROM ig_requests WHERE lane = ? AND at > ?').get(lane, sinceMs) as {
    at: number | null;
  };
  return row.at;
}

/** When the newest logged request (either lane) was sent, or null when the log is empty. */
export function lastRequestAt(db: Database): number | null {
  return (db.prepare('SELECT MAX(at) AS at FROM ig_requests').get() as { at: number | null }).at;
}

/**
 * How many 429s the log holds since the newest `ok` answer (either lane), which is the pacer's streak: as live, only an
 * `ok` ends it, so other answers in between do not. Every 429 counts when there is no `ok` row at all.
 */
export function rateLimitStreak(db: Database): number {
  const ok = db.prepare("SELECT at, id FROM ig_requests WHERE outcome = 'ok' ORDER BY at DESC, id DESC LIMIT 1").get() as
    | { at: number; id: number }
    | undefined;
  const after = ok === undefined ? '' : ' AND (at > ? OR (at = ? AND id > ?))';
  const args = ok === undefined ? [] : [ok.at, ok.at, ok.id];
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ig_requests WHERE outcome = 'rate_limited'${after}`).get(...args) as {
    n: number;
  };
  return row.n;
}

/** Up to `limit` logged requests, newest first, as plain objects with exactly the `IgRequestEntry` fields. */
export function recentRequests(db: Database, limit: number): IgRequestEntry[] {
  // SQLite reads a negative LIMIT as "no limit", so anything below 1 asks for nothing.
  const count = Math.max(0, Math.trunc(limit) || 0);
  const rows = db
    .prepare('SELECT at, lane, kind, status, outcome, ms FROM ig_requests ORDER BY at DESC, id DESC LIMIT ?')
    .all(count) as IgRequestEntry[];
  return rows.map(({ at, lane, kind, status, outcome, ms }) => ({ at, lane, kind, status, outcome, ms }));
}

/** Deletes the requests sent before `olderThanMs` (an epoch-ms cutoff). */
export function pruneRequestLog(db: Database, olderThanMs: number): void {
  db.prepare('DELETE FROM ig_requests WHERE at < ?').run(olderThanMs);
}
