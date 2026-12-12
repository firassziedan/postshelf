import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { loadConfig } from '../src/config.ts';
import type { AppConfig } from '../src/config.ts';
import { backupDatabase } from '../src/db/backup.ts';
import { openDatabase } from '../src/db/connection.ts';
import { acquireDataDirLock, DataDirLockedError } from '../src/db/dataDirLock.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { OWNER_ONLY_UMASK } from '../src/db/ownerOnly.ts';
import { withTransaction } from '../src/db/transaction.ts';
import { downloadDirFor, itemFileName, postJson } from '../src/downloads/files.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { thumbFileName } from '../src/instagram/thumbs.ts';
import { getPost } from '../src/library/posts.ts';
import { buildSearchText } from '../src/text/normalize.ts';
import { ART_SIZE, paintPicture } from './demo/art.ts';
import { DEMO_FOLDERS, DEMO_LABELS } from './demo/content.ts';
import { DEMO_IMPORTS, DEMO_NOW, planDemo } from './demo/plan.ts';
import type { DemoPost } from './demo/plan.ts';

// The demo library: about 120 made-up saved posts from 16 made-up accounts, with labels, folders, notes, watched and
// removed posts, a few in the Trash, a thumbnail for every post and a downloaded copy of some, all generated here with
// no network and no real data. For screenshots, and for trying the app in one command (`npm run demo`).
//
//   npm run demo:seed                          seeds .demo/data (and .demo/media for the downloads)
//   IGD_DATA_DIR=… IGD_MEDIA_DIR=… npm run demo:seed
//
// It never mixes demo posts into a real library: it refuses a data dir whose library has anything in it (posts, labels,
// folders or imports), and the repo's own data/ unless that folder is empty. A library it seeded itself is left as it
// is (exit 0), so running it twice is fine. The server must then run with the same IGD_DATA_DIR and IGD_MEDIA_DIR.

/** Where the demo lives when IGD_DATA_DIR / IGD_MEDIA_DIR are not set, relative to the repo (gitignored). */
export const DEMO_DATA_DIR = '.demo/data';
export const DEMO_MEDIA_DIR = '.demo/media';
/** The settings key that marks a library as the demo's own. */
export const DEMO_SETTING = 'demo.library';
/** A file the seed leaves in the media folder it wrote the downloads to, so that a later seed may write there again. */
export const DEMO_MEDIA_MARKER = '.postshelf-demo';

export type DemoDirs = Pick<AppConfig, 'dataDir' | 'dbPath' | 'backupsDir' | 'thumbsDir' | 'mediaDir'>;

export type SeedCounts = {
  posts: number;
  accounts: number;
  reels: number;
  carousels: number;
  watched: number;
  removed: number;
  trashed: number;
  notes: number;
  labels: number;
  folders: number;
  downloaded: number;
  arabic: number;
};

export type SeedResult =
  | { status: 'seeded'; counts: SeedCounts; mediaNote: string | null }
  | { status: 'already-demo' }
  | { status: 'refused'; reason: string };

/** The data and media dirs the seed writes to: IGD_DATA_DIR and IGD_MEDIA_DIR, or the `.demo` ones. */
export function demoDirs(env: NodeJS.ProcessEnv = process.env): DemoDirs {
  return loadConfig({
    IGD_DATA_DIR: env.IGD_DATA_DIR?.trim() ? env.IGD_DATA_DIR : DEMO_DATA_DIR,
    IGD_MEDIA_DIR: env.IGD_MEDIA_DIR?.trim() ? env.IGD_MEDIA_DIR : DEMO_MEDIA_DIR,
  });
}

/** The entries of `dir`; none when it is not there. */
function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

const count = (db: Database, sql: string): number => Number((db.prepare(sql).get() as { n: number }).n);

/** Why the library in `db` must not be seeded, 'demo' when it is the demo's own already, or null when it may be. */
function existingLibrary(db: Database): string | 'demo' | null {
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version > MIGRATIONS.length) return 'its library was written by a newer version of the app';
  if (version === 0) return null;
  if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(DEMO_SETTING)) return 'demo';
  const used =
    count(db, 'SELECT count(*) AS n FROM posts') +
    count(db, 'SELECT count(*) AS n FROM labels') +
    count(db, 'SELECT count(*) AS n FROM folders') +
    count(db, 'SELECT count(*) AS n FROM imports');
  return used === 0 ? null : 'its library already has posts, labels, folders or imports, and is not a demo library';
}

/**
 * Seeds the demo library into `dirs` unless that would touch a real one (see the file's comment). `realDataDir` is the
 * repo's own data/ (refused unless empty). Holds the data dir's lock while it works, so a server running on it is never
 * written under; throws DataDirLockedError when one is.
 */
export function seedDemo(dirs: DemoDirs, opts: { realDataDir: string }): SeedResult {
  // The app's own data folder, with something in it: only a demo library seeded there before may be (left) as it is.
  // Without a library.db there is nothing to look at, and nothing is created in it.
  const ownFolder = dirs.dataDir === opts.realDataDir && entries(dirs.dataDir).length > 0;
  const ownFolderReason = `${dirs.dataDir} is the app's own data folder and is not empty`;
  if (ownFolder && !existsSync(dirs.dbPath)) return { status: 'refused', reason: ownFolderReason };
  const lock = acquireDataDirLock(dirs.dataDir);
  try {
    const db = openDatabase(dirs.dbPath);
    try {
      const existing = existingLibrary(db);
      if (existing === 'demo') return { status: 'already-demo' };
      if (ownFolder) return { status: 'refused', reason: ownFolderReason };
      if (existing !== null) return { status: 'refused', reason: `${dirs.dataDir}: ${existing}` };
      migrate(db, () => backupDatabase(db, dirs.backupsDir, 'migration'));
      const posts = planDemo();
      writeThumbnails(dirs.thumbsDir, posts);
      const ids = writeLibrary(db, posts);
      const mediaNote = writeDownloads(db, dirs.mediaDir, posts, ids);
      return { status: 'seeded', counts: countsOf(db, posts), mediaNote };
    } finally {
      db.close();
    }
  } finally {
    lock.release();
  }
}

const isTall = (post: DemoPost) => post.kind !== 'post';

function writeThumbnails(thumbsDir: string, posts: DemoPost[]): void {
  mkdirSync(thumbsDir, { recursive: true });
  for (const post of posts)
    writeFileSync(join(thumbsDir, thumbFileName(post.shortcode)), paintPicture(post.shortcode, post.account.theme, isTall(post)));
}

const URL_SEGMENTS = { reel: 'reel', post: 'p', tv: 'tv' } as const;
const PRODUCT_TYPES = { 1: 'feed', 2: 'clips', 8: 'carousel_container' } as const;

/** Every row of the demo library, in one transaction; returns the posts' ids by shortcode. */
function writeLibrary(db: Database, posts: DemoPost[]): Map<string, number> {
  return withTransaction(db, () => {
    const importIds = DEMO_IMPORTS.map((imp, i) => {
      const brought = posts.filter((p) => p.importIndex === i).length;
      return Number(
        db
          .prepare(
            `INSERT INTO imports (filenames, status, started_at, staged_at, committed_at, items_in_file, added, marked_removed, restored)
             VALUES (?, 'committed', ?, ?, ?, ?, ?, ?, 0)`,
          )
          .run(
            JSON.stringify(imp.filenames),
            imp.committedAt - 40,
            imp.committedAt - 30,
            imp.committedAt,
            // The recent export holds every post still saved by then; the first one only the posts saved before it.
            i === 0 ? brought : posts.filter((p) => p.removedAt === null).length,
            brought,
            i === 0 ? 0 : posts.filter((p) => p.removedAt !== null).length,
          ).lastInsertRowid,
      );
    });

    // What Instagram would have said about each post (as enrichment writes it), and what the user did with it.
    const enrich = db.prepare(
      `UPDATE posts SET ig_pk = ?, media_type = ?, product_type = ?, taken_at = ?, duration_s = ?, width = 1080, height = ?,
         carousel_count = ?, owner_is_private = ?, thumb_path = ?, enriched_at = ?, ig_status = ?, watched_at = ?,
         removed_at = ?, trashed_at = ?, note = ?, note_updated_at = ?, search_text = ?
       WHERE id = ?`,
    );
    const ids = new Map<string, number>();
    for (const post of posts) {
      const { account, shortcode, kind } = post;
      const id = insertParsedPost(
        db,
        {
          shortcode,
          shortcodeRaw: shortcode,
          url: `https://www.instagram.com/${URL_SEGMENTS[kind]}/${shortcode}/`,
          kind,
          caption: post.caption,
          ownerUsername: account.username,
          ownerName: account.name,
          ownerUrl: `https://www.instagram.com/${account.username}/`,
          hashtags: [...post.hashtags],
          brandPartners: [],
          fbid: null,
          savedAt: post.savedAt,
          raw: { demo: true },
        },
        { importId: importIds[post.importIndex], source: 'export' },
      );
      ids.set(shortcode, id);
      const search = buildSearchText({
        caption: post.caption,
        ownerUsername: account.username,
        ownerName: account.name,
        hashtags: post.hashtags,
        note: post.note,
      });
      enrich.run(
        shortcodeToPk(shortcode),
        post.mediaType,
        kind === 'tv' ? 'igtv' : PRODUCT_TYPES[post.mediaType],
        post.takenAt,
        post.durationS,
        isTall(post) ? 1920 : 1350,
        post.carouselCount,
        account.isPrivate ? 1 : 0,
        thumbFileName(shortcode),
        post.savedAt + 600, // enriched (and its thumbnail saved) just after it was saved
        post.removedAt === null ? 'ok' : 'unavailable',
        post.watchedAt,
        post.removedAt,
        post.trashedAt,
        post.note,
        post.note === '' ? null : Math.min(post.savedAt + 2 * 86_400, DEMO_NOW),
        search,
        id,
      );
    }

    const created = DEMO_IMPORTS[0].committedAt;
    const labelIds = new Map<string, number>();
    for (const label of DEMO_LABELS)
      labelIds.set(
        label.name,
        Number(db.prepare('INSERT INTO labels (name, color, created_at) VALUES (?, ?, ?)').run(label.name, label.color, created).lastInsertRowid),
      );
    const folderIds = new Map<string, number>();
    DEMO_FOLDERS.forEach((folder, position) =>
      folderIds.set(
        folder.name,
        Number(
          db
            .prepare('INSERT INTO folders (name, emoji, position, created_at) VALUES (?, ?, ?, ?)')
            .run(folder.name, folder.emoji, position, created).lastInsertRowid,
        ),
      ),
    );
    const addLabel = db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)');
    const addToFolder = db.prepare('INSERT INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, ?)');
    for (const post of posts) {
      const id = ids.get(post.shortcode) as number;
      for (const name of post.labels) addLabel.run(id, labelIds.get(name) as number);
      for (const name of post.folders) addToFolder.run(folderIds.get(name) as number, id, post.savedAt + 3600);
    }
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(DEMO_SETTING, JSON.stringify({ version: 1, now: DEMO_NOW }));
    return ids;
  });
}

/**
 * Writes a downloaded copy of the posts planned as downloaded (pictures only: a reel's copy is its still) into
 * `mediaDir`, as the download queue lays them out, and marks them done. Only into a media folder that is missing,
 * empty or the demo's own: never among someone's real downloads. Returns why nothing was written, or null.
 */
function writeDownloads(db: Database, mediaDir: string, posts: DemoPost[], ids: Map<string, number>): string | null {
  const found = entries(mediaDir);
  if (found.length > 0 && !found.includes(DEMO_MEDIA_MARKER))
    return `${mediaDir} is not empty, so no downloaded copies were written there`;
  const done = db.prepare(
    `UPDATE posts SET download_state = 'done', download_dir = ?, download_bytes = ?, downloaded_at = ?, download_lane = 'background',
       download_requested_at = ?, media_json = ? WHERE id = ?`,
  );
  const labelNames = db.prepare('SELECT l.name FROM labels l JOIN post_labels pl ON pl.label_id = l.id WHERE pl.post_id = ? ORDER BY l.name');
  const folderNames = db.prepare('SELECT f.name FROM folders f JOIN folder_posts fp ON fp.folder_id = f.id WHERE fp.post_id = ? ORDER BY f.position');
  try {
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(join(mediaDir, DEMO_MEDIA_MARKER), 'Downloaded copies of the PostShelf demo library (npm run demo:seed).\n');
    const marks: [string, number, number, string, number][] = [];
    for (const post of posts.filter((p) => p.downloaded)) {
      const id = ids.get(post.shortcode) as number;
      const detail = getPost(db, id);
      if (detail === null) continue;
      const rel = downloadDirFor({ ownerUsername: post.account.username, shortcode: post.shortcode });
      const dir = join(mediaDir, rel);
      mkdirSync(dir, { recursive: true });
      const files: string[] = [];
      let bytes = 0;
      for (let n = 1; n <= (post.carouselCount ?? 1); n++) {
        const name = itemFileName(n, 'image');
        const picture = paintPicture(n === 1 ? post.shortcode : `${post.shortcode}/${n}`, post.account.theme, isTall(post));
        writeFileSync(join(dir, name), picture);
        files.push(name);
        bytes += picture.length;
      }
      const at = post.savedAt + 3 * 3600;
      const names = (stmt: typeof labelNames) => stmt.all(id).map((r) => r.name as string);
      const sidecar = postJson(detail, names(labelNames), names(folderNames), files, at);
      writeFileSync(join(dir, 'post.json'), sidecar);
      // The slides' sizes, which the player shapes its frame by; no links: the copy on disk is all there is to play.
      const { cols, rows } = isTall(post) ? ART_SIZE.tall : ART_SIZE.photo;
      const slide = { type: 'image', width: cols * 8, height: rows * 8, imageUrl: '', videoUrl: null, durationS: null };
      marks.push([rel, bytes + Buffer.byteLength(sidecar), at, JSON.stringify(files.map(() => slide)), id]);
    }
    withTransaction(db, () => {
      for (const [rel, bytes, at, slides, id] of marks) done.run(rel, bytes, at, at - 60, slides, id);
    });
    return null;
  } catch (err) {
    return `no downloaded copies were written to ${mediaDir}: ${(err as Error).message}`;
  }
}

function countsOf(db: Database, posts: DemoPost[]): SeedCounts {
  return {
    posts: posts.length,
    accounts: new Set(posts.map((p) => p.account.username)).size,
    reels: posts.filter((p) => p.mediaType === 2).length,
    carousels: posts.filter((p) => p.mediaType === 8).length,
    watched: posts.filter((p) => p.watchedAt !== null).length,
    removed: posts.filter((p) => p.removedAt !== null).length,
    trashed: posts.filter((p) => p.trashedAt !== null).length,
    notes: posts.filter((p) => p.note !== '').length,
    labels: DEMO_LABELS.length,
    folders: DEMO_FOLDERS.length,
    downloaded: count(db, "SELECT count(*) AS n FROM posts WHERE download_state = 'done'"),
    arabic: posts.filter((p) => /[؀-ۿ]/u.test(p.caption)).length,
  };
}

function main(): number {
  const dirs = demoDirs();
  // What it writes (the data dir it may create among it) is this user's alone, as what the server writes is.
  process.umask(OWNER_ONLY_UMASK);
  let result: SeedResult;
  try {
    result = seedDemo(dirs, { realDataDir: loadConfig({}).dataDir });
  } catch (err) {
    if (!(err instanceof DataDirLockedError)) throw err;
    console.error(`error: ${err.message}`);
    return 1;
  }
  if (result.status === 'refused') {
    console.error(`error: not seeding the demo library: ${result.reason}.`);
    console.error(`Point IGD_DATA_DIR at an empty folder, or leave it unset to use ${DEMO_DATA_DIR}.`);
    return 1;
  }
  if (result.status === 'already-demo') {
    console.log(`${dirs.dataDir} already holds the demo library; nothing to do.`);
    return 0;
  }
  const c = result.counts;
  console.log(`Demo library seeded in ${dirs.dataDir}`);
  console.log(
    `${c.posts} posts from ${c.accounts} accounts (${c.reels} videos, ${c.carousels} carousels, ${c.arabic} in Arabic) · ` +
      `${c.watched} watched · ${c.removed} removed from Instagram · ${c.trashed} in the Trash · ${c.notes} notes · ` +
      `${c.labels} labels · ${c.folders} folders · ${c.downloaded} downloaded`,
  );
  if (result.mediaNote !== null) console.log(`note: ${result.mediaNote}`);
  return 0;
}

// Importable for its tests without running: only `node server/scripts/seed-demo.ts` is the entry point.
if (import.meta.main) process.exitCode = main();
