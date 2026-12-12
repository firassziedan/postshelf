import { createFileVaultCheck } from './auth/fileVault.ts';
import { createAuthService } from './auth/service.ts';
import { passkeyOrigins } from './auth/webauthn.ts';
import { loadConfig } from './config.ts';
import type { AppConfig } from './config.ts';
import { backupDatabase, removeInterruptedMigrationBackups } from './db/backup.ts';
import { openDatabase } from './db/connection.ts';
import { acquireDataDirLock, DataDirLockedError } from './db/dataDirLock.ts';
import { migrate } from './db/migrations.ts';
import { OWNER_ONLY_UMASK, restrictDataDir, restrictLibraryOnce } from './db/ownerOnly.ts';
import { createDownloadQueue } from './downloads/queue.ts';
import type { DownloadQueue } from './downloads/queue.ts';
import { buildApp } from './http/app.ts';
import { sweepAbandonedImports } from './import/importer.ts';
import { clearImportsDir } from './import/uploads.ts';
import { createInstagramService } from './instagram/service.ts';
import type { InstagramService } from './instagram/service.ts';
import { localName, loopbackPortFree, phoneBanner, SYSTEM_NETWORK } from './lan.ts';

type Lock = ReturnType<typeof acquireDataDirLock>;

/** Migrates the library and serves it; returns 0 once it is listening, or the exit code of a start that failed. */
async function serve(config: AppConfig, lock: Lock): Promise<number> {
  // Files an older version made (under the usual umask) become this user's alone too: the data dir and what the
  // library keeps at its top now, before the database is opened; the rest once the server listens.
  restrictDataDir(config.dataDir);
  // A half-written copy of the library left by a migration backup cut short; with the lock held, none is under way.
  removeInterruptedMigrationBackups(config.backupsDir);
  const db = openDatabase(config.dbPath);
  let instagram: InstagramService | null = null;
  let downloads: DownloadQueue | null = null;
  try {
    migrate(db, () => backupDatabase(db, config.backupsDir, 'migration'));
    instagram = createInstagramService({ db, config });
    downloads = createDownloadQueue({ db, config, svc: instagram });
    const auth = createAuthService({
      db,
      clock: instagram.clock,
      fileVault: createFileVaultCheck(),
      passkeyOrigins: passkeyOrigins(config.allowedOrigins),
    });
    auth.pruneExpired(); // sessions that died while the server was down
    const app = await buildApp({ db, config, instagram, downloads, auth, logger: true });
    try {
      // Phone access listens on `::`, which would not fail while another process holds this computer's own 127.0.0.1 port.
      if (config.lan) await loopbackPortFree(config.port);
      await app.listen({ host: config.host, port: config.port });
    } catch (err) {
      const host = config.host.includes(':') ? `[${config.host}]` : config.host;
      console.error(`error: cannot listen on ${host}:${config.port}: ${(err as Error).message}`);
      await downloads.close();
      instagram.close();
      db.close();
      return 1;
    }
    // Leftovers of an earlier run are only cleared once this process owns the port: a second instance that
    // fails to listen must not touch the running one's uploads, imports or downloads.
    sweepAbandonedImports(db);
    clearImportsDir(config.importsDir);
    downloads.start(); // downloads left half-done go back in the queue, and the queue goes on
    // In the background and once per library: the start must not wait on a media folder on another disk. A media
    // folder the user named keeps everything but the library's own download folders as it is.
    void restrictLibraryOnce(db, { dataDir: config.dataDir, mediaDir: config.mediaDir, ownMediaDir: config.mediaDirIsDefault });

    // Closing the app closes the download queue and the Instagram service (the bridge socket and every timer); closing
    // the database on the way out lets SQLite fold its write-ahead log back into the file. In place before the banner:
    // a Ctrl+C the moment it shows must still release the data-dir lock.
    const stop = () => {
      void app.close().finally(() => {
        db.close();
        lock.release();
        process.exit(0);
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log(`PostShelf on http://127.0.0.1:${config.port}`);
    // Phone access (IGD_LAN=1, L7): the addresses to open on a phone, and who can open the dashboard by them. The .local
    // name was asked of macOS before the server listened, and is remembered.
    if (config.lan) {
      const name = await localName(SYSTEM_NETWORK);
      console.log(phoneBanner(config.port, name, SYSTEM_NETWORK.interfaces(), auth.isEnabled()).join('\n'));
    }
    return 0;
  } catch (err) {
    await downloads?.close();
    instagram?.close();
    db.close();
    throw err;
  }
}

async function main(): Promise<number> {
  const config = loadConfig();
  // Everything this server creates (the data dir, the database, backups, thumbnails, downloads) is for this macOS
  // user alone: the password lock would mean little if other users could read the files.
  process.umask(OWNER_ONLY_UMASK);
  // Before the database is even opened: a second server on this data dir must neither migrate it under the
  // first one nor touch its port.
  let lock: Lock;
  try {
    lock = acquireDataDirLock(config.dataDir);
  } catch (err) {
    if (!(err instanceof DataDirLockedError)) throw err;
    console.error(`error: ${err.message}`);
    return 1;
  }

  let exitCode = 1;
  try {
    exitCode = await serve(config, lock);
    return exitCode;
  } finally {
    // A server that is up lets go of the lock itself, in stop(), after closing the database. Every other way out
    // of here (a failed migration, a port in use, a crash while starting) ends the process, so it lets go now.
    if (exitCode !== 0) lock.release();
  }
}

process.exitCode = await main();
