import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { commitImport, getPreview, listImports, stageImport } from '../src/import/importer.ts';
import { ConflictError } from '../src/library/errors.ts';
import { createTestDb, tempDir, writeExport } from './helpers.ts';
import type { ExportItem } from './helpers.ts';

// When an import keeps its preview, and when a commit takes a backup.

const A = { code: 'A', savedAt: 100 };
const B = { code: 'B', savedAt: 200 };
const C = { code: 'C', savedAt: 300 };

const stage = (db: Database, items: ExportItem[]) => {
  const path = writeExport(items);
  return stageImport(db, [{ path, name: basename(path) }]);
};
const count = (db: Database, sql: string, ...params: number[]) =>
  Number((db.prepare(sql).get(...params) as { n: number }).n);
const status = (db: Database, id: number) =>
  (db.prepare('SELECT status FROM imports WHERE id = ?').get(id) as { status: string }).status;

/** A backups folder already holding ten older backups (the rotation is full). */
function fullBackupsDir(): { dir: string; old: string[] } {
  const dir = tempDir();
  const old = Array.from({ length: 10 }, (_, i) => `library-202001${String(i + 1).padStart(2, '0')}-000000-import.db`);
  for (const name of old) writeFileSync(join(dir, name), '');
  return { dir, old };
}

test('a newer upload replaces a preview that is still waiting for a decision', async () => {
  const db = createTestDb();
  const committed = await stage(db, [A]);
  commitImport(db, committed, { backupsDir: tempDir() });
  const first = await stage(db, [A, B]);
  // An upload from the terminal that is still being read is not a preview yet, and is left alone.
  db.exec("INSERT INTO imports (id, filenames, status, started_at) VALUES (99, '[]', 'staging', 1)");

  const second = await stage(db, [A, B, C]);
  assert.equal(status(db, first), 'discarded');
  assert.equal(count(db, 'SELECT count(*) AS n FROM import_items WHERE import_id = ?', first), 0, 'its staged rows are freed');
  assert.throws(() => getPreview(db, first), ConflictError, 'the page that showed it finds it out of date');
  assert.throws(() => commitImport(db, first, { backupsDir: tempDir() }), ConflictError);
  assert.equal(status(db, 99), 'staging');
  assert.equal(status(db, committed), 'committed');

  assert.equal(getPreview(db, second).newCount, 2);
  assert.equal(commitImport(db, second, { backupsDir: tempDir() }).added, 2);
  assert.deepEqual(listImports(db).filter((i) => i.status === 'staged'), []);
});

test('a commit that changes nothing takes no backup, so it cannot push an older one out', async () => {
  const db = createTestDb();
  await stage(db, [A, B]).then((id) => commitImport(db, id, { backupsDir: tempDir() }));
  const { dir, old } = fullBackupsDir();

  const again = await stage(db, [A, B]);
  const result = commitImport(db, again, { backupsDir: dir });
  assert.deepEqual([result.added, result.markedRemoved, result.restored], [0, 0, 0]);
  assert.equal(result.backupPath, null);
  assert.deepEqual(readdirSync(dir).sort(), old);
  assert.equal((db.prepare('SELECT backup_path FROM imports WHERE id = ?').get(again) as { backup_path: unknown }).backup_path, null);
  assert.equal(status(db, again), 'committed');
});

test('a commit that changes something backs up first, and only rotates the backups once it has succeeded', async () => {
  const db = createTestDb();
  await stage(db, [A]).then((id) => commitImport(db, id, { backupsDir: tempDir() }));
  const { dir, old } = fullBackupsDir();

  // A commit that fails inside its transaction keeps every older backup.
  const failing = await stage(db, [A, { code: 'NEW', savedAt: 350 }]);
  db.exec(`CREATE TRIGGER fail_new BEFORE INSERT ON posts WHEN new.shortcode = 'NEW' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  assert.throws(() => commitImport(db, failing, { backupsDir: dir }), /boom/);
  assert.deepEqual(readdirSync(dir).filter((name) => old.includes(name)), old, 'nothing was rotated out');
  db.exec('DROP TRIGGER fail_new');

  const result = commitImport(db, failing, { backupsDir: dir });
  assert.equal(result.added, 1);
  assert.ok(result.backupPath !== null && readdirSync(dir).includes(basename(result.backupPath)));
  assert.equal(readdirSync(dir).length, 10, 'the rotation keeps ten');
  assert.ok(!readdirSync(dir).includes(old[0]), 'the oldest went');
  const backup = openDatabase(result.backupPath);
  assert.equal(count(backup, 'SELECT count(*) AS n FROM posts'), 1, 'the backup is the library before the commit');
  backup.close();
});

test('a backup that cannot be rotated out is reported, and the commit that triggered it still stands', async () => {
  const db = createTestDb();
  await stage(db, [A]).then((id) => commitImport(db, id, { backupsDir: tempDir() }));
  const { dir, old } = fullBackupsDir();
  // The oldest backup is replaced by a folder with something in it, which unlink refuses to delete.
  rmSync(join(dir, old[0]));
  mkdirSync(join(dir, old[0]));
  writeFileSync(join(dir, old[0], 'inside'), '');

  const id = await stage(db, [A, B]);
  const problems: unknown[] = [];
  const result = commitImport(db, id, { backupsDir: dir, onPruneError: (err) => problems.push(err) });

  assert.equal(result.added, 1);
  assert.equal(status(db, id), 'committed');
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts'), 2);
  assert.ok(result.backupPath !== null && existsSync(result.backupPath), 'the backup of this commit exists');
  assert.equal(problems.length, 1, 'the failure is handed to the caller to report');
  assert.ok(problems[0] instanceof Error);
  assert.deepEqual(
    listImports(db).find((i) => i.id === id)?.added,
    1,
    'and the import history shows the commit as done',
  );
});
