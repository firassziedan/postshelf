import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Database } from 'node:sqlite';

/** The most a write-ahead log keeps on disk once checkpointed, in bytes (64 MiB). */
export const JOURNAL_SIZE_LIMIT = 64 * 1024 * 1024;

export function openDatabase(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { timeout: 5000 });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  // A select-all bulk action or an import commit can grow the write-ahead log to hundreds of MB; without a limit the
  // file stays that size until the server stops. With one, it is cut back to 64 MiB when it next starts over after a
  // checkpoint.
  db.exec(`PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT}`);
  return db;
}
