import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrations.ts';
import { getSidebarCounts } from '../src/library/counts.ts';
import { listPosts } from '../src/library/query.ts';
import { DEMO_MEDIA_MARKER, DEMO_SETTING, seedDemo } from '../scripts/seed-demo.ts';
import type { DemoDirs } from '../scripts/seed-demo.ts';
import { seedLibrary, tempDir } from './helpers.ts';

/** A data dir and a media dir, both new and empty, the way the seed takes them. */
function freshDirs(): DemoDirs {
  const root = tempDir();
  return loadConfig({ IGD_DATA_DIR: join(root, 'data'), IGD_MEDIA_DIR: join(root, 'media') });
}
/** A "real data dir" that is none of the test's dirs. */
const elsewhere = { realDataDir: join(tempDir(), 'data') };

const isJpeg = (bytes: Buffer) =>
  bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xd8])) && bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]));

test('seedDemo writes the demo library: posts, thumbnails, labels, folders, downloads', () => {
  const dirs = freshDirs();
  const result = seedDemo(dirs, elsewhere);
  assert.equal(result.status, 'seeded');
  if (result.status !== 'seeded') return;
  const { counts } = result;
  assert.equal(counts.posts, 120);
  assert.equal(counts.accounts, 16);
  assert.equal(counts.removed, 5);
  assert.equal(counts.trashed, 3);
  assert.equal(counts.watched, 48); // 40%
  assert.ok(counts.arabic >= 25, `a good share in Arabic, got ${counts.arabic}`);
  assert.ok(counts.downloaded > 10 && counts.notes >= 10 && counts.carousels > 5 && counts.reels > 30);
  assert.equal(result.mediaNote, null);

  const db = openDatabase(dirs.dbPath);
  try {
    const sidebar = getSidebarCounts(db);
    assert.equal(sidebar.total, 117); // the Trash is in no count
    assert.equal(sidebar.trashed, 3);
    assert.equal(sidebar.removed, 5);
    assert.equal(sidebar.downloaded, counts.downloaded);
    assert.equal(Object.keys(sidebar.labels).length, 6);
    assert.equal(Object.keys(sidebar.folders).length, 4);

    // Every card has a thumbnail on disk and a version for its URL, and it is a JPEG.
    const all = listPosts(db, { ...DEFAULT_QUERY, view: 'all' }, 0, 500).items;
    assert.equal(all.length, 117);
    for (const card of all) {
      assert.notEqual(card.thumbVersion, null, card.shortcode);
      assert.match(card.shortcode, /^DEMO[A-Za-z0-9]{8}$/);
      assert.ok(isJpeg(readFileSync(join(dirs.thumbsDir, `${card.shortcode}.jpg`))));
    }
    assert.equal(readdirSync(dirs.thumbsDir).length, 120);

    // Search finds Arabic captions and notes, as it would after an import.
    const search = (q: string) => listPosts(db, { ...DEFAULT_QUERY, view: 'all', q }, 0, 500).total;
    assert.ok(search('طبخ') >= 2);
    assert.ok(search('sourdough') >= 1);
    assert.ok(search('spreadsheet') >= 1); // only in a note

    // A downloaded post plays from its files: post.json lists them and they are there.
    const done = db.prepare("SELECT download_dir FROM posts WHERE download_state = 'done' LIMIT 1").get() as { download_dir: string };
    const sidecar = JSON.parse(readFileSync(join(dirs.mediaDir, done.download_dir, 'post.json'), 'utf8')) as { files: string[] };
    assert.ok(sidecar.files.length >= 1);
    for (const name of sidecar.files) assert.ok(isJpeg(readFileSync(join(dirs.mediaDir, done.download_dir, name))));
  } finally {
    db.close();
  }
});

test('seedDemo is deterministic: two seeds give the same library and the same pictures', () => {
  const [a, b] = [freshDirs(), freshDirs()];
  seedDemo(a, elsewhere);
  seedDemo(b, elsewhere);
  const rows = (dirs: DemoDirs) => {
    const db = openDatabase(dirs.dbPath);
    try {
      return db
        .prepare(
          `SELECT shortcode, kind, caption, owner_username, saved_at, watched_at, removed_at, trashed_at, note, download_state,
             (SELECT group_concat(label_id) FROM post_labels WHERE post_id = posts.id) AS labels
           FROM posts ORDER BY id`,
        )
        .all();
    } finally {
      db.close();
    }
  };
  assert.deepEqual(rows(a), rows(b));
  for (const name of readdirSync(a.thumbsDir))
    assert.ok(readFileSync(join(a.thumbsDir, name)).equals(readFileSync(join(b.thumbsDir, name))), name);
});

test('seedDemo leaves its own library as it is on a second run', () => {
  const dirs = freshDirs();
  assert.equal(seedDemo(dirs, elsewhere).status, 'seeded');
  assert.deepEqual(seedDemo(dirs, elsewhere), { status: 'already-demo' });
  const db = openDatabase(dirs.dbPath);
  try {
    assert.equal((db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n, 120);
  } finally {
    db.close();
  }
});

test('seedDemo refuses a real library and changes nothing in it', () => {
  const dirs = freshDirs();
  const db = openDatabase(dirs.dbPath);
  migrate(db);
  seedLibrary(db);
  db.close();

  const result = seedDemo(dirs, elsewhere);
  assert.equal(result.status, 'refused');
  const after = openDatabase(dirs.dbPath);
  try {
    assert.equal((after.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n, 6);
    assert.equal(after.prepare('SELECT 1 FROM settings WHERE key = ?').get(DEMO_SETTING), undefined);
  } finally {
    after.close();
  }
  assert.equal(existsSync(dirs.thumbsDir), false);
  assert.equal(existsSync(dirs.mediaDir), false);
});

test("seedDemo refuses the app's own data folder unless it is empty", () => {
  const dirs = freshDirs();
  mkdirSync(dirs.dataDir, { recursive: true });
  writeFileSync(join(dirs.dataDir, 'notes.txt'), 'something of the user’s');
  const result = seedDemo(dirs, { realDataDir: dirs.dataDir });
  assert.equal(result.status, 'refused');
  assert.deepEqual(readdirSync(dirs.dataDir), ['notes.txt']);

  const empty = freshDirs();
  assert.equal(seedDemo(empty, { realDataDir: empty.dataDir }).status, 'seeded');
  // Seeded there once, it is the demo's own library: a second run leaves it as it is and succeeds, as anywhere else.
  assert.deepEqual(seedDemo(empty, { realDataDir: empty.dataDir }), { status: 'already-demo' });

  // A library there that is not the demo's is refused, even an empty one.
  const unused = freshDirs();
  const db = openDatabase(unused.dbPath);
  migrate(db);
  db.close();
  assert.equal(seedDemo(unused, { realDataDir: unused.dataDir }).status, 'refused');
  assert.equal(existsSync(unused.thumbsDir), false);
});

test('seedDemo writes no downloads into a media folder that has files of its own', () => {
  const dirs = freshDirs();
  mkdirSync(join(dirs.mediaDir, 'someone'), { recursive: true });
  const result = seedDemo(dirs, elsewhere);
  assert.equal(result.status, 'seeded');
  if (result.status !== 'seeded') return;
  assert.equal(result.counts.downloaded, 0);
  assert.match(result.mediaNote ?? '', /not empty/);
  assert.deepEqual(readdirSync(dirs.mediaDir), ['someone']);
  assert.equal(existsSync(join(dirs.mediaDir, DEMO_MEDIA_MARKER)), false);
});
