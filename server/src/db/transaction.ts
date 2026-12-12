import type { Database } from 'node:sqlite';

/**
 * Runs `fn` inside one write transaction: BEGIN IMMEDIATE, COMMIT when it returns, ROLLBACK and rethrow
 * when it throws. `fn` must be synchronous — awaiting inside would let other work on this connection
 * write into the open transaction — and the caller must not already be inside a transaction.
 */
export function withTransaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}
