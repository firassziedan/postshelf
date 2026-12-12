import { existsSync } from 'node:fs';
import { clearPasswordLock } from '../auth/service.ts';
import { loadConfig } from '../config.ts';
import { backupDatabase } from '../db/backup.ts';
import { openDatabase } from '../db/connection.ts';
import { acquireDataDirLock, DataDirLockedError } from '../db/dataDirLock.ts';
import { migrate } from '../db/migrations.ts';
import { OWNER_ONLY_UMASK, restrictDataDir } from '../db/ownerOnly.ts';

// `npm run password:reset` (A16): turns the password lock off when its password is lost. Anyone at a terminal as this
// macOS user can already read the library's files, so this gives nothing away. It holds the data-dir lock throughout,
// as a server does, so it refuses to run while the dashboard is up: it never migrates or changes a database that a
// running server is using.

function main(): number {
  const config = loadConfig();
  // Only an existing library is reset: a mistyped IGD_DATA_DIR must not make a new one, nor the folder for it.
  if (!existsSync(config.dbPath)) {
    console.error(`error: No library at ${config.dataDir}.`);
    return 1;
  }
  process.umask(OWNER_ONLY_UMASK); // what it writes (the lock file, a backup) is this user's alone, as the server's is
  let lock: { release(): void };
  try {
    lock = acquireDataDirLock(config.dataDir);
  } catch (err) {
    if (!(err instanceof DataDirLockedError)) throw err;
    // Another user's process is no dashboard on this library: most likely the lock file was left behind, and the
    // error's own message says it may go (A16a).
    console.error(
      err.otherUser ? `error: ${err.message}` : 'error: the dashboard is running on this library. Stop the dashboard first.',
    );
    return 1;
  }
  try {
    restrictDataDir(config.dataDir);
    const db = openDatabase(config.dbPath);
    try {
      // Brought up to date first, as the import does, so that the sessions table is there to empty.
      migrate(db, () => backupDatabase(db, config.backupsDir, 'migration'));
      clearPasswordLock(db);
    } finally {
      db.close();
    }
  } finally {
    lock.release();
  }
  console.log('The password lock is off. Open Settings to set a new password.');
  return 0;
}

// Importable without running: only `node server/src/cli/resetPassword.ts` is the entry point.
if (import.meta.main) process.exitCode = main();
