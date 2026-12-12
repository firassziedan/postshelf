import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { openDatabase } from './connection.ts';

const REASON = /^[A-Za-z0-9-]+$/;
const BACKUP_NAME = /^library-\d{8}-\d{6}-[A-Za-z0-9-]+\.db$/;
/** A migration backup's `.partial` copy as backupDatabase names it, and the log files SQLite keeps beside it. */
const MIGRATION_PARTIAL = /^library-\d{8}-\d{6}-migration\.db\.partial(?:-wal|-shm|-journal)?$/;
const DEFAULT_KEEP = 10;

/** UTC `YYYYMMDD-HHmmss`, so file names sort in the order the backups were taken. */
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * Writes a consistent, compact copy of the database to `<dir>/library-<YYYYMMDD-HHmmss>-<reason>.db`
 * (`VACUUM INTO`) and returns its path. Must not be called inside a transaction.
 * The copy never contains staged import items: they are rebuildable from the export file and can be as
 * large as the library. It is built under a `.partial` name and only renamed once complete, so a failure
 * leaves nothing that looks like a valid backup.
 */
export function backupDatabase(db: Database, dir: string, reason: string): string {
  if (!REASON.test(reason)) throw new Error(`Invalid backup reason "${reason}"`);
  mkdirSync(dir, { recursive: true });
  // VACUUM INTO refuses to overwrite: a second backup in the same second takes the next free second.
  let when = Date.now();
  let path = join(dir, `library-${stamp(when)}-${reason}.db`);
  while (existsSync(path)) {
    when += 1000;
    path = join(dir, `library-${stamp(when)}-${reason}.db`);
  }
  const partial = `${path}.partial`;
  // A crash can leave a half-written copy under this name, and the log files SQLite keeps beside it; a stale
  // write-ahead log next to the new copy could be replayed into it.
  const removePartial = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(partial + suffix, { force: true });
  };
  try {
    removePartial();
    db.prepare('VACUUM INTO ?').run(partial);
    const copy = openDatabase(partial);
    try {
      // VACUUM INTO already wrote a compact copy; the second VACUUM only gives back the space of deleted staged items,
      // and rewriting the whole file for nothing was most of a migration backup's wait (commit and discard both empty
      // import_items, so there usually are none).
      if (copy.prepare('SELECT 1 FROM import_items LIMIT 1').get() !== undefined) {
        copy.exec('DELETE FROM import_items');
        copy.exec('VACUUM');
      }
    } finally {
      copy.close();
    }
    renameSync(partial, path);
  } catch (err) {
    removePartial();
    throw err;
  }
  return path;
}

/** Deletes all but the newest `keep` backups in `dir` and returns the deleted file names, oldest first. */
export function pruneBackups(dir: string, keep = DEFAULT_KEEP): string[] {
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError(`keep must be a positive integer, got ${keep}`);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const backups = names.filter((name) => BACKUP_NAME.test(name)).sort();
  const doomed = backups.slice(0, Math.max(0, backups.length - keep));
  for (const name of doomed) unlinkSync(join(dir, name));
  return doomed;
}

/**
 * Deletes what a migration backup cut short (a crash, a kill) left in `dir`, under the names backupDatabase gives it,
 * and nothing else. Every migration backup is taken under the data-dir lock, so while the caller holds it none is being
 * written; an import's backup is not (the import CLI takes it without the lock), so its leftovers are not touched. A
 * failure is reported on stderr, never thrown: the start goes on, and the next one tries again.
 */
export function removeInterruptedMigrationBackups(dir: string): void {
  try {
    const leftovers = readdirSync(dir).filter((name) => MIGRATION_PARTIAL.test(name));
    for (const name of leftovers) rmSync(join(dir, name), { force: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // no backup was ever taken here
    console.error(`warning: what an interrupted backup left in ${dir} could not be deleted: ${(err as Error).message}`);
  }
}
