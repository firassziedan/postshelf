import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PostDetail } from '../../../shared/types.ts';

// Downloaded posts on disk: one folder per post, `<owner>/<shortcode>/` inside the media folder, holding the post's
// items as 01.mp4, 02.jpg, … and a post.json written last. Every path is checked to stay inside the media folder, by
// name and (for what is written or removed) after symlinks too: nothing is ever written or deleted outside it.

/** The sidecar that describes a post outside the app. A folder without it is not a finished download. */
export const POST_JSON = 'post.json';
/** What a file being written is called until it is whole (see saveCdnFile). */
export const PARTIAL_SUFFIX = '.partial';
/** What playback says of a download whose files went away. */
export const MISSING_FILES_MESSAGE = 'The downloaded files are missing — download again';
/** What the file route says while the media folder (or a download in it) can't be read, but may come back. */
export const MEDIA_UNREADABLE_MESSAGE = "The downloaded files can't be read right now. Is the disk with the media folder connected?";
/** An item's file as the queue names it (see itemFileName). */
const ITEM_FILE = /^\d{2,3}\.(?:mp4|jpg)$/;

/** The media folder can't be written to now (its disk is unplugged, say): downloads wait for it, they don't fail. */
export class MediaUnreachableError extends Error {
  constructor() {
    super('The media folder is not there.');
    this.name = 'MediaUnreachableError';
  }
}

/** A download path that would leave the media folder (or is not a post's folder where one is needed). */
export class MediaPathError extends Error {
  constructor(message = 'A download path must stay inside the media folder.') {
    super(message);
    this.name = 'MediaPathError';
  }
}

/** One path segment: anything but letters, digits, `.`, `_` and `-` becomes `_`; nothing, `.` or `..` is `_unknown`. */
function segment(value: string | null): string {
  const cleaned = (value ?? '').replace(/[^A-Za-z0-9._-]/gu, '_');
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_unknown' : cleaned;
}

/** A post's folder inside the media folder: `<owner>/<shortcode>`, each made safe as one plain segment. */
export const downloadDirFor = (post: { ownerUsername: string | null; shortcode: string }): string =>
  `${segment(post.ownerUsername)}/${segment(post.shortcode)}`;

/** Item `n` (from 1) of a post: `01.mp4` for a video, `02.jpg` for a picture. */
export const itemFileName = (n: number, type: 'image' | 'video'): string =>
  `${String(n).padStart(2, '0')}.${type === 'video' ? 'mp4' : 'jpg'}`;

/** `rel` (relative to `mediaDir`) as an absolute path; throws MediaPathError unless it is strictly inside `mediaDir`. */
export function resolveInMedia(mediaDir: string, rel: string): string {
  const root = resolve(mediaDir);
  const path = resolve(root, rel);
  const inside = relative(root, path);
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new MediaPathError();
  return path;
}

/** A post's folder: inside `mediaDir`, and exactly `<owner>/<shortcode>`, never the media folder or an owner's. */
export function postDirIn(mediaDir: string, rel: string): string {
  const path = resolveInMedia(mediaDir, rel);
  if (relative(resolve(mediaDir), path).split(sep).length !== 2) throw new MediaPathError('Not a download folder.');
  return path;
}

/** Throws MediaPathError unless `path` (which exists) is inside the media folder once symlinks are followed. */
export async function assertInsideMedia(mediaDir: string, path: string): Promise<void> {
  const [root, real] = await Promise.all([realpath(mediaDir), realpath(path)]);
  const inside = relative(root, real);
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new MediaPathError();
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
/** `path` is a folder (through a symlink too): for the media folder, its disk is connected and it can be looked into. */
const isDir = (path: string) => stat(path).then((found) => found.isDirectory(), () => false);

/** `path` is a symlink that leads nowhere: lstat finds the link, stat does not find where it points. */
const isDanglingLink = async (path: string) =>
  (await lstat(path).then((found) => found.isSymbolicLink(), () => false)) && !(await stat(path).then(() => true, () => false));

/**
 * Whether downloads can be written into the media folder now: it is a folder (through a symlink too), or it is
 * missing and its direct parent is a folder, and then it is made here. A media folder whose parent is missing as well
 * (`/Volumes/Ext/media` with the disk unplugged), a dangling symlink, or one that can't be made is not: nothing is
 * made anywhere above it, and nothing on another disk stands in for it.
 */
export async function mediaReachable(mediaDir: string): Promise<boolean> {
  if (await isDir(mediaDir)) return true;
  if ((await lstat(mediaDir).then(() => true, () => false)) || !(await isDir(dirname(resolve(mediaDir))))) return false;
  return mkdir(mediaDir).then(
    () => true,
    () => isDir(mediaDir),
  );
}

/**
 * The folder to read the free space of, for display before anything is downloaded: the media folder, or its direct
 * parent while it does not exist yet (so reading never makes it); null when neither is there, or it is a dangling
 * symlink (its disk is away, and another disk's free space would mislead).
 */
export async function freeSpaceDir(mediaDir: string): Promise<string | null> {
  if (await isDir(mediaDir)) return mediaDir;
  if (await isDanglingLink(mediaDir)) return null;
  const parent = dirname(resolve(mediaDir));
  return (await isDir(parent)) ? parent : null;
}

/**
 * How a read of a download went: found, `missing` (the media folder is there, and the download's folder or one of its
 * files is not: ENOENT), or `unreadable` (anything else: the media folder is gone, as with an unplugged disk, or a read
 * failed for another reason, such as EACCES). Only `missing` means the files are gone for good.
 */
export type DiskRead<T> = T | 'missing' | 'unreadable';

/** `missing` for an ENOENT while the media folder is still there (checked again: a disk can go away mid-read). */
const failedRead = async (mediaDir: string, err: unknown): Promise<'missing' | 'unreadable'> =>
  isMissing(err) && (await isDir(mediaDir)) ? 'missing' : 'unreadable';
const exists = (err: unknown) => {
  if ((err as NodeJS.ErrnoException | null)?.code !== 'EEXIST') throw err;
};

/**
 * Makes post folder `rel` (and its owner's folder) and returns its path. The media folder must be reachable (see
 * mediaReachable; MediaUnreachableError otherwise), and each level is checked once it exists: an owner folder that is
 * a symlink out of the media folder is refused before anything is made inside it.
 */
export async function makePostDir(mediaDir: string, rel: string): Promise<string> {
  const path = postDirIn(mediaDir, rel);
  if (!(await mediaReachable(mediaDir))) throw new MediaUnreachableError();
  const owner = dirname(path);
  await mkdir(owner).catch(exists);
  await assertInsideMedia(mediaDir, owner);
  await mkdir(path).catch(exists);
  await assertInsideMedia(mediaDir, path);
  return path;
}

/**
 * Removes post folder `rel` and everything in it, then its owner's folder if that is left empty. A folder that is not
 * there is fine; one that leads outside the media folder (a symlink) is refused, and nothing is removed.
 */
export async function removePostDir(mediaDir: string, rel: string): Promise<void> {
  const path = postDirIn(mediaDir, rel);
  try {
    await assertInsideMedia(mediaDir, path);
  } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  await rm(path, { recursive: true, force: true });
  await rmdir(dirname(path)).catch(() => {}); // only ever removes an empty folder
}

/** Deletes the `*.partial` files in post folder `rel` (left by a process that stopped mid-download), and nothing else. */
export async function removePartials(mediaDir: string, rel: string): Promise<void> {
  const path = postDirIn(mediaDir, rel);
  let names: string[];
  try {
    await assertInsideMedia(mediaDir, path);
    names = await readdir(path);
  } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  for (const name of names) if (name.endsWith(PARTIAL_SUFFIX)) await unlink(join(path, name)).catch(() => {});
}

/**
 * The item files of a finished download, in order, as its post.json lists them. `missing` only when the media folder
 * is there and the download's folder, its post.json or a file it lists is not; `unreadable` for any other failure
 * (an unplugged disk, EACCES, a post.json the queue did not write, a path outside the media folder).
 */
export async function downloadedFiles(mediaDir: string, rel: string | null): Promise<DiskRead<string[]>> {
  if (rel === null) return 'missing';
  let path: string;
  try {
    path = postDirIn(mediaDir, rel);
  } catch {
    return 'unreadable';
  }
  if (!(await isDir(mediaDir))) return 'unreadable';
  let files: unknown;
  try {
    files = (JSON.parse(await readFile(join(path, POST_JSON), 'utf8')) as { files?: unknown }).files;
  } catch (err) {
    return failedRead(mediaDir, err);
  }
  if (!Array.isArray(files) || files.length === 0 || !files.every((f) => typeof f === 'string' && ITEM_FILE.test(f))) return 'unreadable';
  for (const name of files as string[]) {
    try {
      if (!(await stat(join(path, name))).isFile()) return 'unreadable';
    } catch (err) {
      return failedRead(mediaDir, err);
    }
  }
  return files as string[];
}

/**
 * Item `n` (from 1) of post folder `rel`, its size and type for the browser: `missing` when the media folder is there
 * and the file is not, `unreadable` when it can't be told (see DiskRead).
 */
export async function itemPath(
  mediaDir: string,
  rel: string,
  n: number,
): Promise<DiskRead<{ path: string; size: number; contentType: string }>> {
  if (!(await isDir(mediaDir))) return 'unreadable';
  for (const [type, contentType] of [
    ['video', 'video/mp4'],
    ['image', 'image/jpeg'],
  ] as const) {
    let path: string;
    try {
      path = resolveInMedia(mediaDir, join(rel, itemFileName(n, type)));
    } catch {
      return 'unreadable';
    }
    try {
      const found = await stat(path);
      if (found.isFile()) return { path, size: found.size, contentType };
    } catch (err) {
      if (!isMissing(err)) return 'unreadable';
    }
  }
  return (await isDir(mediaDir)) ? 'missing' : 'unreadable';
}

/** Unix seconds as an ISO 8601 date. */
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/**
 * The post.json of a download (P12): the post as the library has it now, its labels and folders by name, and its
 * files in order. `now` (unix seconds) is when it was downloaded. Written once, at download time.
 */
export function postJson(detail: PostDetail, labels: string[], folders: string[], files: string[], now: number): string {
  const sidecar = {
    shortcode: detail.shortcode,
    url: detail.url,
    kind: detail.kind,
    caption: detail.caption,
    owner: { username: detail.ownerUsername, name: detail.ownerName },
    savedAt: iso(detail.savedAt),
    labels,
    folders,
    note: detail.note,
    downloadedAt: iso(now),
    files,
  };
  return `${JSON.stringify(sidecar, null, 2)}\n`;
}
