import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import type { Database } from 'node:sqlite';
import type { ImportPreview } from '../../../shared/types.ts';
import { loadConfig } from '../config.ts';
import type { AppConfig } from '../config.ts';
import { backupDatabase } from '../db/backup.ts';
import { openDatabase } from '../db/connection.ts';
import { acquireDataDirLock, DataDirLockedError } from '../db/dataDirLock.ts';
import { hasPendingMigrations, migrate } from '../db/migrations.ts';
import { OWNER_ONLY_UMASK, restrictDataDir } from '../db/ownerOnly.ts';
import { commitImport, discardImport, getPreview, stageImport } from '../import/importer.ts';
import { ExportFormatError } from '../import/parseExport.ts';
import { ConflictError } from '../library/errors.ts';

const USAGE = 'Usage: npm run import -- <saved_posts.json ...> [--yes]';

function summary(p: ImportPreview): string {
  return [
    `items ${p.itemsInFile}`,
    `unreadable ${p.unreadable}`,
    `duplicates ${p.duplicatesInFile}`,
    `new ${p.newCount}`,
    `already ${p.alreadyPresent}`,
    `will mark removed ${p.toMarkRemoved}`,
    `will restore ${p.toRestore}`,
    `will fix saved date ${p.savedDatesToFix}`,
  ].join(' · ');
}

function skipReason(p: ImportPreview): string | null {
  if (p.removalSkippedReason === 'first_import')
    return 'Not checking for removed posts: no earlier saves in your library to compare against.';
  if (p.removalSkippedReason === 'low_overlap')
    return (
      'Not checking for removed posts: only ' +
      `${Math.round((p.overlapRatio ?? 0) * 100)}% of your earlier saves are in this file (needs 50%).`
    );
  return null;
}

/** Asks on the terminal; a closed or empty input counts as "no". */
function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((done) => {
    rl.once('close', () => done(false));
    rl.question(question, (answer) => {
      done(/^y(es)?$/i.test(answer.trim()));
      rl.close();
    });
  });
}

/**
 * Brings the schema up to date. A migration runs only while holding the data-dir lock, so it can't race a
 * running server; with nothing pending there is nothing to protect and the lock is not looked at.
 * Throws DataDirLockedError when a migration is due and a server holds the library.
 */
function migrateLibrary(db: Database, config: AppConfig): void {
  const upgrade = () => migrate(db, () => backupDatabase(db, config.backupsDir, 'migration'));
  if (!hasPendingMigrations(db)) {
    upgrade(); // changes nothing, but still refuses a library written by a newer app
    return;
  }
  const lock = acquireDataDirLock(config.dataDir);
  try {
    upgrade();
  } finally {
    lock.release();
  }
}

/**
 * The message for a ConflictError. When the import is no longer staged (discarded or committed meanwhile, or
 * discarded before the CLI even got its id back: `status` undefined) it ends with what to do. Any other
 * conflict, such as the library changing during the commit, says what it says and nothing more.
 */
export function conflictMessage(err: ConflictError, status: string | undefined): string {
  return status === 'staged'
    ? err.message
    : `${err.message} — another import or a server start replaced it; run the import again.`;
}

const importStatus = (db: Database, importId: number | undefined): string | undefined =>
  importId === undefined
    ? undefined
    : (db.prepare('SELECT status FROM imports WHERE id = ?').get(importId) as { status: string } | undefined)?.status;

/** Returns the files to import and whether to skip the confirmation, or null after printing why not. */
function parseCommandLine(): { files: { path: string; name: string }[]; yes: boolean } | null {
  try {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(2),
      options: { yes: { type: 'boolean', short: 'y' } },
      allowPositionals: true,
    });
    if (positionals.length > 0)
      return { files: positionals.map((p) => ({ path: resolve(p), name: basename(p) })), yes: values.yes === true };
    console.error(USAGE);
  } catch (err) {
    console.error(`${(err as Error).message}\n${USAGE}`);
  }
  return null;
}

async function main(): Promise<number> {
  const command = parseCommandLine();
  if (command === null) return 2;
  const { files, yes } = command;

  const config = loadConfig();
  // What it writes (the database, backups) is this user's alone, as the server's is, and so is the data dir.
  process.umask(OWNER_ONLY_UMASK);
  restrictDataDir(config.dataDir);
  const db = openDatabase(config.dbPath);
  let importId: number | undefined;
  try {
    migrateLibrary(db, config);
    console.log(`Reading ${files.map((f) => f.name).join(', ')} …`);
    importId = await stageImport(db, files);
    const preview = getPreview(db, importId);
    console.log(summary(preview));
    const reason = skipReason(preview);
    if (reason) console.log(reason);

    if (!yes && !(await confirm('Commit? [y/N] '))) {
      discardImport(db, importId);
      console.log('Nothing was imported.');
      return 0;
    }
    const result = commitImport(db, importId, {
      backupsDir: config.backupsDir,
      onPruneError: (err) =>
        console.error(`warning: the import is done, but old backups could not be deleted: ${(err as Error).message}`),
    });
    console.log(`added ${result.added} · marked removed ${result.markedRemoved} · restored ${result.restored}`);
    if (result.savedDatesFixed > 0) console.log(`saved dates set from the file: ${result.savedDatesFixed}`);
    console.log(`backup: ${result.backupPath ?? 'none — nothing changed, no backup needed'}`);
    return 0;
  } catch (err) {
    if (err instanceof ExportFormatError || (err as NodeJS.ErrnoException).code === 'ENOENT') {
      console.error(`error: ${(err as Error).message}`);
      return 1;
    }
    if (err instanceof DataDirLockedError) {
      // Another user's process is no dashboard on this library: most likely its lock file was left behind, and the
      // error's own message says it may go (A16a).
      console.error(
        err.otherUser
          ? `error: ${err.message}`
          : 'error: the dashboard server is running on this library; stop it, then run the import again.',
      );
      return 1;
    }
    // Something else discarded or committed this import meanwhile (a server that started and swept it, another
    // import, the history page): either way it is over, and running the import again starts from the file.
    if (err instanceof ConflictError) {
      console.error(`error: ${conflictMessage(err, importStatus(db, importId))}`);
      return 1;
    }
    throw err;
  } finally {
    db.close();
  }
}

// Importable for its tests without running: only `node server/src/cli/import.ts` is the entry point.
if (import.meta.main) process.exitCode = await main();
