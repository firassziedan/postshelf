import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { stageImport } from '../src/import/importer.ts';
import { backupDatabase, pruneBackups, removeInterruptedMigrationBackups } from '../src/db/backup.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { createTestDb, tempDir, writeExport } from './helpers.ts';

const insertPost = (db: ReturnType<typeof createTestDb>, code: string) =>
  db
    .prepare(
      `INSERT INTO posts (shortcode, shortcode_raw, url, kind, saved_at)
       VALUES (?, ?, 'https://www.instagram.com/p/x/', 'post', 1)`,
    )
    .run(code, code);

const pragma = (db: ReturnType<typeof createTestDb>, name: string) =>
  Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[0]);

test('backupDatabase copies an in-memory database to a timestamped file', () => {
  const db = createTestDb();
  insertPost(db, 'A');
  insertPost(db, 'B');
  const dir = join(tempDir(), 'nested', 'backups'); // created on demand
  const path = backupDatabase(db, dir, 'import');
  assert.equal(path.startsWith(dir), true);
  assert.match(path.slice(dir.length + 1), /^library-\d{8}-\d{6}-import\.db$/);
  assert.deepEqual(readdirSync(dir), [path.slice(dir.length + 1)]);

  const copy = openDatabase(path);
  assert.deepEqual(
    copy.prepare('SELECT shortcode FROM posts ORDER BY shortcode').all().map((r) => r.shortcode),
    ['A', 'B'],
  );
  assert.equal((copy.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, MIGRATIONS.length);
  copy.close();

  insertPost(db, 'C'); // the live database is untouched and keeps working
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n), 3);
});

test('backupDatabase works on a WAL file database', () => {
  const dir = tempDir();
  const db = openDatabase(join(dir, 'library.db'));
  migrate(db);
  insertPost(db, 'A');
  const path = backupDatabase(db, join(dir, 'backups'), 'migration');
  assert.match(path, /-migration\.db$/);
  const copy = openDatabase(path);
  assert.equal(Number((copy.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n), 1);
  copy.close();
  db.close();
});

test('backups taken within the same second get distinct names in order', () => {
  const db = createTestDb();
  const dir = tempDir();
  const paths = [1, 2, 3].map(() => backupDatabase(db, dir, 'import'));
  assert.equal(new Set(paths).size, 3);
  assert.deepEqual([...paths].sort(), paths, 'names sort in the order the backups were taken');
  for (const path of paths) assert.ok(existsSync(path));
});

test('backupDatabase rejects reasons that are not safe in a file name', () => {
  const db = createTestDb();
  const dir = tempDir();
  for (const reason of ['', '../evil', 'a/b', 'a b', "it's"])
    assert.throws(() => backupDatabase(db, dir, reason), /reason/, reason);
  assert.deepEqual(readdirSync(dir), []);
});

test('pruneBackups keeps the newest 10', () => {
  const dir = tempDir();
  const names = Array.from({ length: 12 }, (_, i) => `library-20260101-0000${String(i + 1).padStart(2, '0')}-x.db`);
  for (const name of [...names].reverse()) writeFileSync(join(dir, name), '');
  writeFileSync(join(dir, 'notes.txt'), '');
  writeFileSync(join(dir, 'library.db'), '');
  const deleted = pruneBackups(dir);
  assert.deepEqual(deleted, names.slice(0, 2));
  assert.deepEqual(readdirSync(dir).sort(), ['library.db', 'notes.txt', ...names.slice(2)].sort());
});

test('pruneBackups honours keep and tolerates a missing folder', () => {
  const dir = tempDir();
  const names = ['library-20260101-000001-a.db', 'library-20260102-000001-b.db', 'library-20260103-000001-a.db'];
  for (const name of names) writeFileSync(join(dir, name), '');
  assert.deepEqual(pruneBackups(dir, 5), []);
  assert.deepEqual(pruneBackups(dir, 1), names.slice(0, 2));
  assert.deepEqual(readdirSync(dir), [names[2]]);
  assert.deepEqual(pruneBackups(join(dir, 'missing')), []);
});

test('a backup taken while an import is staged holds no staged items', async () => {
  const db = createTestDb();
  insertPost(db, 'A');
  const path = writeExport([{ code: 'X', savedAt: 1 }, { code: 'Y', savedAt: 2 }]);
  const importId = await stageImport(db, [{ path, name: 'saved_posts.json' }]);
  const count = (d: typeof db, table: string) =>
    Number((d.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
  assert.equal(count(db, 'import_items'), 2);

  const dir = tempDir();
  const backup = openDatabase(backupDatabase(db, dir, 'import'));
  assert.equal(count(backup, 'import_items'), 0);
  assert.equal(count(backup, 'posts'), 1);
  assert.equal(backup.prepare('SELECT status FROM imports WHERE id = ?').get(importId)?.status, 'staged');
  assert.equal((backup.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  assert.equal(pragma(backup, 'freelist_count'), 0, 'the staged items\' space is given back');
  backup.close();
  assert.equal(count(db, 'import_items'), 2, 'the live database keeps its staged items');
  assert.deepEqual(readdirSync(dir).filter((name) => !name.endsWith('.db')), []);
});

test('a backup of a library with nothing staged is complete and compact without a second rewrite', () => {
  const dir = tempDir();
  const db = openDatabase(join(dir, 'library.db'));
  migrate(db);
  for (let n = 0; n < 2_000; n++) insertPost(db, `P${n}`);
  db.exec("DELETE FROM posts WHERE shortcode LIKE 'P1%'"); // leaves free pages in the live file
  assert.ok(pragma(db, 'freelist_count') > 0);

  const backup = openDatabase(backupDatabase(db, join(dir, 'backups'), 'migration'));
  assert.equal((backup.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  assert.equal(pragma(backup, 'freelist_count'), 0, 'VACUUM INTO alone writes a compact copy');
  const posts = (d: typeof db) => d.prepare('SELECT shortcode FROM posts ORDER BY id').all().map((r) => r.shortcode);
  assert.deepEqual(posts(backup), posts(db));
  assert.equal(pragma(backup, 'user_version'), MIGRATIONS.length);
  backup.close();
  db.close();
  assert.deepEqual(readdirSync(join(dir, 'backups')).filter((name) => !name.endsWith('.db')), []);
});

test('a failing backup leaves nothing under a valid backup name', () => {
  const db = createTestDb();
  insertPost(db, 'A');
  db.exec("INSERT INTO imports (id, filenames, status, started_at) VALUES (1, '[]', 'staged', 1)");
  db.exec("INSERT INTO import_items (import_id, shortcode, saved_at, payload) VALUES (1, 'X', 1, '{}')");
  // The trigger is copied into the backup, where stripping the staged items trips over it.
  db.exec(`CREATE TRIGGER no_delete BEFORE DELETE ON import_items BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  const dir = tempDir();
  assert.throws(() => backupDatabase(db, dir, 'import'), /boom/);
  assert.deepEqual(readdirSync(dir), [], 'no .db file and no .partial leftovers');
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n), 1);
});

test('a .partial file left by a crash neither blocks a backup nor counts as one', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1, 0, 0, 0) });
  const db = createTestDb();
  const dir = tempDir();
  const stale = join(dir, 'library-20260101-000000-import.db.partial');
  writeFileSync(stale, 'half a backup');
  const path = backupDatabase(db, dir, 'import');
  assert.equal(path, join(dir, 'library-20260101-000000-import.db'));
  assert.deepEqual(readdirSync(dir), ['library-20260101-000000-import.db']);

  const orphan = join(dir, 'library-20250101-000000-import.db.partial');
  writeFileSync(orphan, 'x');
  writeFileSync(join(dir, 'library-20250102-000000-import.db'), '');
  assert.deepEqual(pruneBackups(dir, 1), ['library-20250102-000000-import.db']);
  assert.ok(existsSync(orphan), 'prune ignores .partial files');
});

test('what a crashed earlier attempt left under the same name is gone before the new copy is written', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1, 0, 0, 0) });
  const db = createTestDb();
  insertPost(db, 'A');
  const dir = tempDir();
  const partial = join(dir, 'library-20260101-000000-import.db.partial');
  const leftovers = ['', '-wal', '-shm', '-journal'].map((suffix) => partial + suffix);
  for (const path of leftovers) writeFileSync(path, 'left by a crash');
  // A stale write-ahead log next to the new copy could be replayed into it: look when SQLite writes the copy.
  let presentWhenCopied: string[] | undefined;
  const prepare = db.prepare.bind(db);
  t.mock.method(db, 'prepare', (sql: string) => {
    if (sql.startsWith('VACUUM INTO')) presentWhenCopied = leftovers.filter((path) => existsSync(path)).map((p) => basename(p));
    return prepare(sql);
  });

  const path = backupDatabase(db, dir, 'import');
  assert.deepEqual(presentWhenCopied, []);
  assert.deepEqual(readdirSync(dir), [basename(path)]);
  const copy = openDatabase(path);
  assert.equal(Number((copy.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n), 1);
  copy.close();
});

test('what an interrupted migration backup left is deleted, and nothing else', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const dir = tempDir();
  const partial = 'library-20261026-120000-migration.db.partial';
  const leftovers = ['', '-wal', '-shm', '-journal'].map((suffix) => partial + suffix);
  const kept = [
    'library-20261026-115959-migration.db', // a finished backup
    // An import's: the import CLI takes it without the data-dir lock, so it may be under way right now.
    'library-20261026-120000-import.db.partial',
    'notes.partial',
    `${partial}.bak`,
    `old-${partial}`,
    'library-2026-120000-migration.db.partial',
  ];
  for (const name of [...leftovers, ...kept]) writeFileSync(join(dir, name), 'x');

  removeInterruptedMigrationBackups(dir);
  assert.deepEqual(readdirSync(dir).sort(), [...kept].sort());
  removeInterruptedMigrationBackups(join(dir, 'missing')); // no backup was ever taken
  assert.equal(errors.mock.callCount(), 0);

  // A folder that cannot be read is a warning, never a failed start.
  writeFileSync(join(dir, partial), 'x');
  chmodSync(dir, 0o000);
  t.after(() => chmodSync(dir, 0o700));
  removeInterruptedMigrationBackups(dir);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /^warning: .+: EACCES/);
});
