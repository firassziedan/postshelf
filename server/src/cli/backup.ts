import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Database } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { OWNER_ONLY_UMASK } from '../db/ownerOnly.ts';

// A full, restorable copy of the library in a folder of your choosing (by default Documents, which many computers sync to a cloud drive):
// a consistent snapshot of the database, the downloads, and the thumbnails as one archive (a cloud drive uploads one big file
// far more reliably than 76k small ones, and the thumbnails cannot be fetched again once Instagram's links expire).
// Safe while the server runs: VACUUM INTO reads one snapshot and never blocks the server's writes.

const USAGE = 'Usage: npm run backup -- [--to <folder>] [--keep <n>]';
const DEFAULT_ROOT = join(homedir(), 'Documents', 'PostShelf Backups');
/** The folders this command makes, and the only ones `--keep` ever deletes. */
const BACKUP_FOLDER = /^\d{4}-\d{2}-\d{2}(?:-\d+)?$/;

type Options = { root: string; keep: number | null };

function parseCommandLine(): Options | null {
  try {
    const { values } = parseArgs({ options: { to: { type: 'string' }, keep: { type: 'string' } } });
    const root = resolve(values.to ?? process.env.IGD_BACKUP_DIR ?? DEFAULT_ROOT);
    let keep: number | null = null;
    if (values.keep !== undefined) {
      keep = Number(values.keep);
      if (!Number.isInteger(keep) || keep < 1) throw new Error(`--keep must be a whole number of 1 or more`);
    }
    return { root, keep };
  } catch (err) {
    console.error(`${(err as Error).message}\n${USAGE}`);
    return null;
  }
}

/** Today's local date as YYYY-MM-DD, with -2, -3 … when a backup already took that name, so nothing is overwritten. */
function freeFolderName(root: string): string {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let name = day;
  for (let n = 2; existsSync(join(root, name)); n++) name = `${day}-${n}`;
  return name;
}

/** Snapshots the live database into `dest` and checks the copy; returns the post count. */
function snapshotDatabase(dbPath: string, dest: string): number {
  const live = new Database(dbPath, { readOnly: true, timeout: 30_000 });
  try {
    live.prepare('VACUUM INTO ?').run(dest);
  } finally {
    live.close();
  }
  const copy = new Database(dest, { readOnly: true });
  try {
    const { integrity_check } = copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity_check !== 'ok') throw new Error(`the database copy failed its integrity check: ${integrity_check}`);
    return (copy.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n;
  } finally {
    copy.close();
  }
}

const countFiles = (dir: string): number =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== '.DS_Store').length;

/** Archives `<parent>/<name>` into `tarPath` and returns how many files went in. */
function archiveFolder(parent: string, name: string, tarPath: string): number {
  const run = spawnSync('tar', ['-cf', tarPath, '--exclude', '.DS_Store', '-C', parent, name], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`tar failed: ${run.stderr.trim() || `exit ${run.status}`}`);
  const list = spawnSync('tar', ['-tf', tarPath], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (list.status !== 0) throw new Error(`could not read back ${basename(tarPath)}: ${list.stderr.trim()}`);
  return list.stdout.split('\n').filter((line) => line && !line.endsWith('/')).length;
}

function restoreNotes(posts: number, media: number | null, thumbs: number | null): string {
  return `PostShelf backup, taken ${new Date().toString()} with \`npm run backup\`.

Contents
  library.db   the whole library (${posts} posts, labels, folders, notes, settings); integrity_check = ok
${media === null ? '' : `  media/       ${media} downloaded files, same layout as <repo>/media\n`}${thumbs === null ? '' : `  thumbs.tar   ${thumbs} grid thumbnails, from <repo>/data/thumbs\n`}
Restore (stop the dashboard first)
  cd <your PostShelf folder>
  mv data/library.db data/library.db.old; rm -f data/library.db-wal data/library.db-shm
  cp "<this folder>/library.db" data/library.db
  rsync -a "<this folder>/media/" media/
  tar -xf "<this folder>/thumbs.tar" -C data
`;
}

/** Deletes the oldest backups this command made beyond the newest `keep`. */
function prune(root: string, keep: number): string[] {
  const ours = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && BACKUP_FOLDER.test(e.name))
    .map((e) => ({ name: e.name, mtime: statSync(join(root, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const gone = ours.slice(keep).map((e) => e.name);
  for (const name of gone) rmSync(join(root, name), { recursive: true, force: true });
  return gone;
}

function main(): number {
  const options = parseCommandLine();
  if (options === null) return 2;
  const config = loadConfig();
  if (!existsSync(config.dbPath)) {
    console.error(`error: no library at ${config.dbPath}`);
    return 1;
  }
  process.umask(OWNER_ONLY_UMASK); // the copy holds the same private data as the library itself

  mkdirSync(options.root, { recursive: true });
  const name = freeFolderName(options.root);
  // Built under a dot-name and renamed once complete, so a failed run never leaves something that looks like a backup.
  const partial = join(options.root, `.partial-${name}`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial);
  try {
    // The database first: files downloaded after the snapshot are harmless extras, rows without their files are not.
    console.log('Snapshotting the database …');
    const posts = snapshotDatabase(config.dbPath, join(partial, 'library.db'));

    let media: number | null = null;
    if (existsSync(config.mediaDir)) {
      console.log('Copying downloads …');
      cpSync(config.mediaDir, join(partial, 'media'), {
        recursive: true,
        preserveTimestamps: true,
        filter: (src) => basename(src) !== '.DS_Store',
      });
      media = countFiles(join(partial, 'media'));
    }

    let thumbs: number | null = null;
    if (existsSync(config.thumbsDir)) {
      console.log('Archiving thumbnails …');
      thumbs = archiveFolder(config.dataDir, basename(config.thumbsDir), join(partial, 'thumbs.tar'));
    }

    writeFileSync(join(partial, 'RESTORE.txt'), restoreNotes(posts, media, thumbs));
    renameSync(partial, join(options.root, name));

    const dest = join(options.root, name);
    console.log(`\nBackup saved: ${dest}`);
    console.log(`  ${posts} posts · ${media ?? 0} downloads · ${thumbs ?? 0} thumbnails`);
    if (options.keep !== null) {
      const gone = prune(options.root, options.keep);
      if (gone.length > 0) console.log(`  removed older backups: ${gone.join(', ')}`);
    }
    return 0;
  } catch (err) {
    rmSync(partial, { recursive: true, force: true });
    console.error(`error: ${(err as Error).message}`);
    return 1;
  }
}

process.exitCode = main();
