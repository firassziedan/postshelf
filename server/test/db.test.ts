import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { JOURNAL_SIZE_LIMIT, openDatabase } from '../src/db/connection.ts';
import { hasPendingMigrations, MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { createTestDb, seedLibrary } from './helpers.ts';

test('migrate creates the schema and is idempotent', () => {
  const db = createTestDb();
  assert.equal(migrate(db), MIGRATIONS.length);
  const names = db
    .prepare("select name from sqlite_master where type='table'")
    .all()
    .map((r) => r.name);
  for (const t of [
    'posts',
    'post_hashtags',
    'labels',
    'post_labels',
    'folders',
    'folder_posts',
    'imports',
    'import_items',
    'settings',
    'posts_fts_words',
    'posts_fts_tri',
    'ig_sync',
    'ig_requests',
    'triage_positions',
  ])
    assert.ok(names.includes(t), t);
});

test('openDatabase sets pragmas', () => {
  const db = openDatabase(':memory:');
  assert.equal((db.prepare('pragma foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
  assert.equal((db.prepare('pragma busy_timeout').get() as { timeout: number }).timeout, 5000);
});

test('openDatabase creates missing directories and uses WAL with synchronous=NORMAL and a size limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'igd-db-'));
  try {
    const db = openDatabase(join(dir, 'nested', 'library.db'));
    assert.equal((db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
    assert.equal((db.prepare('pragma synchronous').get() as { synchronous: number }).synchronous, 1);
    const limit = (db.prepare('pragma journal_size_limit').get() as { journal_size_limit: number }).journal_size_limit;
    assert.equal(limit, JOURNAL_SIZE_LIMIT, 'the write-ahead log is cut back after a big write');
    assert.equal(JOURNAL_SIZE_LIMIT, 67_108_864);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FTS triggers follow search_text (Arabic + substring)', () => {
  const db = createTestDb();
  db.prepare(`insert into posts(shortcode,shortcode_raw,url,kind,saved_at,search_text)
              values('A','A','u','reel',1,'الطبخ سهل')`).run();
  const words = (m: string) =>
    db.prepare('select rowid from posts_fts_words where posts_fts_words match ?').all(m).length;
  const tri = (m: string) =>
    db.prepare('select rowid from posts_fts_tri where posts_fts_tri match ?').all(m).length;
  assert.equal(words('"الطبخ"'), 1);
  assert.equal(tri('"طبخ"'), 1);

  db.prepare("update posts set search_text='pasta' where shortcode='A'").run();
  assert.equal(words('"الطبخ"'), 0);
  assert.equal(words('"pasta"'), 1);
  assert.equal(tri('"طبخ"'), 0);
  assert.equal(tri('"ast"'), 1);

  db.prepare("delete from posts where shortcode='A'").run();
  assert.equal(words('"pasta"'), 0);
  assert.equal(tri('"ast"'), 0);
});

test('deleting a post cascades to labels, folders and hashtags', () => {
  const db = createTestDb();
  const count = (table: string) =>
    (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
  const { lastInsertRowid: postId } = db
    .prepare("insert into posts(shortcode,shortcode_raw,url,kind,saved_at) values('A','A','u','reel',1)")
    .run();
  const { lastInsertRowid: labelId } = db
    .prepare("insert into labels(name,color,created_at) values('Recipes','#ef4444',1)")
    .run();
  const { lastInsertRowid: folderId } = db
    .prepare("insert into folders(name,position,created_at) values('Cooking',0,1)")
    .run();
  db.prepare('insert into post_hashtags(post_id,tag) values(?,?)').run(postId, 'pasta');
  db.prepare('insert into post_labels(post_id,label_id) values(?,?)').run(postId, labelId);
  db.prepare('insert into folder_posts(folder_id,post_id,added_at) values(?,?,1)').run(folderId, postId);
  assert.equal(count('post_hashtags'), 1);
  assert.equal(count('post_labels'), 1);
  assert.equal(count('folder_posts'), 1);

  db.prepare('delete from posts where id = ?').run(postId);

  assert.equal(count('post_hashtags'), 0);
  assert.equal(count('post_labels'), 0);
  assert.equal(count('folder_posts'), 0);
  assert.equal(count('labels'), 1, 'the label itself survives');
  assert.equal(count('folders'), 1, 'the folder itself survives');
});

test('onBeforeUpgrade is not called on a fresh database', () => {
  const db = openDatabase(':memory:');
  let calls = 0;
  migrate(db, () => {
    calls++;
  });
  assert.equal(calls, 0);
});

// The third argument of migrate() lets a test run a shorter or longer list than the shipped one.
const withProbe = (sql: string) => [...MIGRATIONS, sql];

const userVersion = (db: Database) =>
  (db.prepare('pragma user_version').get() as { user_version: number }).user_version;
const hasTable = (db: Database, name: string) =>
  db.prepare("select 1 from sqlite_master where type='table' and name = ?").get(name) !== undefined;

test('onBeforeUpgrade runs once, before pending migrations, on an existing database', () => {
  const db = createTestDb();
  const before = MIGRATIONS.length;
  let calls = 0;
  const version = migrate(
    db,
    () => {
      calls++;
      assert.equal(userVersion(db), before, 'hook runs before the upgrade is applied');
      assert.equal(hasTable(db, 'upgrade_probe'), false);
    },
    withProbe('CREATE TABLE upgrade_probe (x INTEGER)'),
  );
  assert.equal(version, before + 1);
  assert.equal(calls, 1);
  assert.equal(userVersion(db), before + 1);
  assert.equal(hasTable(db, 'upgrade_probe'), true);
});

test('a failing migration rolls back completely and keeps the previous version', () => {
  const db = createTestDb();
  const before = MIGRATIONS.length;
  const failing = withProbe('CREATE TABLE half_done (x INTEGER); INSERT INTO no_such_table VALUES (1)');
  assert.throws(() => migrate(db, undefined, failing), /no_such_table/);
  assert.equal(hasTable(db, 'half_done'), false);
  assert.equal(userVersion(db), before);
});

test('migrate refuses a database written by a newer version of the app', () => {
  const db = openDatabase(':memory:');
  db.exec('pragma user_version = 999');
  assert.throws(() => migrate(db), /newer/);
});

const columnNames = (db: Database, table: string) =>
  db
    .prepare(`pragma table_info(${table})`)
    .all()
    .map((r) => r.name as string);

// What migration v2 adds to posts, in the order it adds them.
const V2_POST_COLUMNS = [
  'ig_pk',
  'media_type',
  'product_type',
  'taken_at',
  'duration_s',
  'width',
  'height',
  'carousel_count',
  'owner_is_private',
  'thumb_path',
  'media_json',
  'media_urls_expire_at',
  'feed_cursor',
  'enriched_at',
  'ig_status',
  'download_state',
  'download_lane',
  'download_requested_at',
  'download_dir',
  'download_bytes',
  'download_error',
  'downloaded_at',
];

test('migration v2 keeps every v1 value', () => {
  const db = openDatabase(':memory:');
  assert.equal(migrate(db, undefined, MIGRATIONS.slice(0, 1)), 1);
  const ids = seedLibrary(db);
  db.prepare('UPDATE posts SET note = ?, note_updated_at = 777 WHERE id = ?').run('remember the salt', ids.p2);

  const v1Columns = columnNames(db, 'posts');
  // Rows have a null prototype; spreading them makes plain objects deepEqual can compare.
  const snapshot = () =>
    db
      .prepare(`SELECT ${v1Columns.join(', ')} FROM posts ORDER BY id`)
      .all()
      .map((row) => ({ ...row }));
  const before = snapshot();
  assert.equal(before.length, 6);
  assert.ok(before.some((post) => post.note === 'remember the salt'));

  let upgrades = 0;
  assert.equal(
    migrate(db, () => upgrades++, MIGRATIONS.slice(0, 2)),
    2,
  );
  assert.equal(upgrades, 1);
  assert.equal(userVersion(db), 2);

  assert.deepEqual(snapshot(), before, 'every v1 column of every post is unchanged');
  assert.deepEqual(columnNames(db, 'posts'), [...v1Columns, ...V2_POST_COLUMNS]);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  assert.equal(count("SELECT count(*) AS n FROM posts WHERE ig_status = 'unknown' AND download_state = 'none'"), 6);
  assert.equal(count('SELECT count(*) AS n FROM posts WHERE download_lane IS NOT NULL'), 0);
  assert.equal(count("SELECT count(*) AS n FROM posts_fts_words WHERE posts_fts_words MATCH '\"Pasta\"'"), 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  const syncRows = db.prepare('SELECT * FROM ig_sync').all().map((row) => ({ ...row }));
  assert.equal(syncRows.length, 1);
  assert.equal(syncRows[0].id, 1);
  assert.equal(syncRows[0].enabled, 0);
  assert.equal(syncRows[0].pages_done, 0);
  assert.equal(count('SELECT count(*) AS n FROM ig_requests'), 0);
  assert.equal(count('SELECT count(*) AS n FROM triage_positions'), 0);
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'posts_download'").get() !== undefined,
  );
});

test('hasPendingMigrations tells whether migrate would change anything', () => {
  const db = openDatabase(':memory:');
  assert.equal(hasPendingMigrations(db), true, 'an empty database still has to be built');
  migrate(db, undefined, MIGRATIONS.slice(0, 1));
  assert.equal(hasPendingMigrations(db), true);
  assert.equal(hasPendingMigrations(db, MIGRATIONS.slice(0, 1)), false);
  migrate(db);
  assert.equal(hasPendingMigrations(db), false);
  db.exec('pragma user_version = 999');
  assert.equal(hasPendingMigrations(db), false, 'a newer database is not upgraded; migrate() refuses it');
});

test('migration v5 adds the list\'s covering index to an existing library and changes no value', () => {
  const db = openDatabase(':memory:');
  assert.equal(migrate(db, undefined, MIGRATIONS.slice(0, 4)), 4);
  seedLibrary(db);
  const dump = () =>
    db
      .prepare('SELECT * FROM posts ORDER BY id')
      .all()
      .map((row) => ({ ...row }));
  const before = dump();
  const hasIndex = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'posts_list'").get();
  assert.equal(hasIndex(), undefined);

  let upgrades = 0;
  assert.equal(
    migrate(db, () => upgrades++, MIGRATIONS.slice(0, 5)),
    5,
  );
  assert.equal(upgrades, 1, 'an existing library is backed up first, as for every upgrade');
  assert.notEqual(hasIndex(), undefined);
  assert.deepEqual(dump(), before, 'every post is unchanged');
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => ({ ...row })), [{ integrity_check: 'ok' }]);
});
