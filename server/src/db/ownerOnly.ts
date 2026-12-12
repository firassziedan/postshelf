import { chmodSync, lstatSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { chmod, lstat, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Database } from 'node:sqlite';
import { postDirIn } from '../downloads/files.ts';

// The library's files are this macOS user's alone (A1). Every local account can reach the server on 127.0.0.1, where
// the password lock stops it; it must not read library.db, the backups, the thumbnails or the downloads straight from
// disk instead. Under the default umask (022) macOS makes folders 0755 and files 0644, readable by the `staff` group
// that every local account is in.
//
// What this version makes is owner-only from the start (the umask). What an older one made is tightened, and only what
// the library made, never a whole tree: IGD_DATA_DIR and IGD_MEDIA_DIR can name any folder, a disk's root or a shared
// one among them. It is done in two steps. The data dir and what the library keeps at its top, on every start before
// the database is opened: a few paths, and once the data dir is the owner's alone nobody else reaches anything in it.
// The rest (the files in backups/, imports/ and thumbs/, and the downloads) once per library, after the server listens:
// a media folder on a network disk, or one that has to wake up, must not hold up the start.

/** The umask the server and the CLIs run under, set before they create anything: folders 0700, files 0600. */
export const OWNER_ONLY_UMASK = 0o077;

const GROUP_AND_OTHERS = 0o077;
/** What the library keeps at the top of its data dir. */
const DATA_DIR_ENTRIES = ['library.db', 'library.db-wal', 'library.db-shm', 'server.lock', 'backups', 'imports', 'thumbs'];
/** The data dir's folders whose files are the library's: the backups, uploads being imported and the thumbnails. */
const DATA_DIR_FOLDERS = ['backups', 'imports', 'thumbs'];
/** The settings key that records that the files from before this version were tightened. */
const DONE_KEY = 'files.ownerOnly';

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
const warn = (dir: string, err: unknown) =>
  console.error(`warning: other macOS users may be able to read some of ${dir}: ${(err as Error).message}`);
/** The mode `found` should have, without the group's and everyone else's bits; null when it has none of them. */
const ownerOnlyMode = (found: Stats): number | null => (found.mode & GROUP_AND_OTHERS ? found.mode & 0o700 : null);

/**
 * Makes the data dir (followed when it is a symlink) this user's alone, and what the library keeps at its top:
 * library.db and its -wal and -shm, server.lock, and the backups, imports and thumbs folders themselves. The owner's
 * own bits stay, a symlink among them is neither changed nor followed, and anything else there is left as it is. A
 * handful of stats, on every start, by the server and the CLIs alike. A data dir that is not there yet is fine; a
 * failure (a file of another user's, say) is reported on stderr, never thrown.
 */
export function restrictDataDir(dataDir: string): void {
  let failure: unknown = null;
  const paths = [dataDir, ...DATA_DIR_ENTRIES.map((name) => join(dataDir, name))];
  for (const [i, path] of paths.entries()) {
    try {
      const found = i === 0 ? statSync(path) : lstatSync(path);
      const mode = found.isSymbolicLink() ? null : ownerOnlyMode(found);
      if (mode !== null) chmodSync(path, mode);
    } catch (err) {
      if (!isMissing(err)) failure ??= err;
    }
  }
  if (failure !== null) warn(dataDir, failure);
}

/** Takes the group's and everyone else's bits off `path` unless it is a symlink; returns whether it is a real folder. */
async function restrictPath(path: string): Promise<boolean> {
  const found = await lstat(path);
  if (found.isSymbolicLink()) return false;
  const mode = ownerOnlyMode(found);
  if (mode !== null) await chmod(path, mode);
  return found.isDirectory();
}

/** Runs `steps` one after the other; the first failure but ENOENT (something went away meanwhile), or null. */
async function firstFailure(steps: (() => Promise<unknown>)[]): Promise<unknown> {
  let failure: unknown = null;
  for (const step of steps) await step().catch((err: unknown) => (isMissing(err) ? null : (failure ??= err)));
  return failure;
}

/**
 * Folder `dir` (not a symlink) and what is in it, one level: nothing deeper. An entry that fails, or went away since
 * the listing, does not stop the others; the first failure but ENOENT is thrown once they are all done.
 */
async function restrictFolder(dir: string): Promise<void> {
  if (!(await restrictPath(dir))) return;
  const failure = await firstFailure((await readdir(dir)).map((name) => () => restrictPath(join(dir, name))));
  if (failure !== null) throw failure;
}

export type LibraryFiles = {
  dataDir: string;
  mediaDir: string;
  /** Whether the media folder is the dashboard's own (the default `<repo>/media`), and not one the user named. */
  ownMediaDir: boolean;
  /** The downloads' folders, `<owner>/<shortcode>` relative to `mediaDir`, as `posts.download_dir` holds them. */
  downloadDirs: string[];
};

/**
 * Makes the rest of what the library made this user's alone: the files in backups/, imports/ and thumbs/, and the
 * downloads. These are the media folder itself when it is the dashboard's own (and not a symlink), and each `<owner>`
 * and `<owner>/<shortcode>` folder that `downloadDirs` names, with the files in it. Nothing deeper and no symlink is
 * changed (an owner's folder that is a symlink keeps its posts' folders out too), nor anything else in a media folder
 * the user named. One path at a time, so that a slow disk keeps one of Node's I/O threads busy, never all of them.
 *
 * Returns whether it went through: false after a failure (reported on stderr, never thrown), and while downloads are
 * listed but the media folder is not there (its disk is unplugged, say).
 */
export async function restrictLibraryFiles({ dataDir, mediaDir, ownMediaDir, downloadDirs }: LibraryFiles): Promise<boolean> {
  const dataFailure = await firstFailure(DATA_DIR_FOLDERS.map((name) => () => restrictFolder(join(dataDir, name))));
  if (dataFailure !== null) warn(dataDir, dataFailure);

  const mediaThere = await stat(mediaDir).then((found) => found.isDirectory(), () => false);
  if (!mediaThere) return dataFailure === null && downloadDirs.length === 0;
  // Grouped by owner in one pass: a library can list tens of thousands of downloads.
  const postsByOwner = new Map<string, string[]>();
  for (const rel of downloadDirs) {
    let path: string;
    try {
      path = postDirIn(mediaDir, rel); // exactly `<owner>/<shortcode>` inside the media folder
    } catch {
      continue;
    }
    const posts = postsByOwner.get(dirname(path));
    if (posts === undefined) postsByOwner.set(dirname(path), [path]);
    else posts.push(path);
  }
  // The dashboard's own media folder, unless it is a symlink: then it is left as it is, like a folder the user named.
  const steps: (() => Promise<unknown>)[] = ownMediaDir ? [() => restrictPath(mediaDir)] : [];
  for (const [owner, posts] of postsByOwner) {
    let ownerIsFolder = false;
    steps.push(async () => (ownerIsFolder = await restrictPath(owner)));
    for (const post of posts) steps.push(async () => ownerIsFolder && (await restrictFolder(post)));
  }
  const mediaFailure = await firstFailure(steps);
  if (mediaFailure !== null) warn(mediaDir, mediaFailure);
  return dataFailure === null && mediaFailure === null;
}

/**
 * Runs restrictLibraryFiles once per library, for the downloads the library lists. The settings record that it went
 * through, so that it is not repeated on every start and leaves alone what the user changed since; until then, every
 * start tries again. It never throws: the server may close the database meanwhile, and the next start tries again.
 */
export async function restrictLibraryOnce(db: Database, files: Omit<LibraryFiles, 'downloadDirs'>): Promise<void> {
  try {
    if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(DONE_KEY) !== undefined) return;
    const rows = db.prepare('SELECT DISTINCT download_dir AS dir FROM posts WHERE download_dir IS NOT NULL').all() as { dir: string }[];
    if (!(await restrictLibraryFiles({ ...files, downloadDirs: rows.map((row) => row.dir) }))) return;
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run(DONE_KEY, '1');
  } catch {
    // The database went away under it: the server is stopping.
  }
}
