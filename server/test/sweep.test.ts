import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { getPreview, listImports, stageImport, sweepAbandonedImports } from '../src/import/importer.ts';
import { clearImportsDir } from '../src/import/uploads.ts';
import { ConflictError } from '../src/library/errors.ts';
import { createTestDb, seedLibrary, tempDir, writeExport } from './helpers.ts';

const DAY = 24 * 60 * 60;
const NOW = 2_000_000_000;

/**
 * An imports row with two staged items; `stagedAt` is null for an import that never finished staging. It was
 * started a minute before it was staged, or at `startedAt`.
 */
function addImport(db: Database, status: string, stagedAt: number | null, startedAt = (stagedAt ?? NOW) - 60): number {
  const id = Number(
    db
      .prepare("INSERT INTO imports (filenames, status, started_at, staged_at) VALUES ('[\"x.json\"]', ?, ?, ?)")
      .run(status, startedAt, stagedAt).lastInsertRowid,
  );
  const item = db.prepare("INSERT INTO import_items (import_id, shortcode, saved_at, payload) VALUES (?, ?, 1, '{}')");
  item.run(id, 'A');
  item.run(id, 'B');
  return id;
}

const state = (db: Database, id: number) => ({
  status: (db.prepare('SELECT status FROM imports WHERE id = ?').get(id) as { status: string }).status,
  items: Number((db.prepare('SELECT count(*) AS n FROM import_items WHERE import_id = ?').get(id) as { n: number }).n),
});

test('imports left behind are discarded with their staged items, recent ones and live readers are kept', () => {
  const db = createTestDb();
  seedLibrary(db);
  const posts = Number((db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n);
  // Still being read after a quarter of an hour: the process reading it died.
  const crashed = addImport(db, 'staging', null, NOW - 16 * 60);
  // Started a minute ago: an import from the terminal that is reading its file right now.
  const reading = addImport(db, 'staging', null, NOW - 60);
  const fifteen = addImport(db, 'staging', null, NOW - 15 * 60);
  const stale = addImport(db, 'staged', NOW - 8 * DAY);
  const sevenDays = addImport(db, 'staged', NOW - 7 * DAY);
  const recent = addImport(db, 'staged', NOW - 6 * DAY);
  const committed = addImport(db, 'committed', NOW - 30 * DAY);
  const discarded = addImport(db, 'discarded', NOW - 30 * DAY);

  assert.equal(sweepAbandonedImports(db, NOW), 2);

  assert.deepEqual(state(db, crashed), { status: 'discarded', items: 0 });
  assert.deepEqual(state(db, reading), { status: 'staging', items: 2 }, 'a live import is left to finish');
  assert.deepEqual(state(db, fifteen), { status: 'staging', items: 2 }, 'only strictly older than 15 minutes goes');
  assert.deepEqual(state(db, stale), { status: 'discarded', items: 0 });
  assert.deepEqual(state(db, sevenDays), { status: 'staged', items: 2 }); // only strictly older than a week goes
  assert.deepEqual(state(db, recent), { status: 'staged', items: 2 });
  assert.deepEqual(state(db, committed), { status: 'committed', items: 2 });
  assert.deepEqual(state(db, discarded), { status: 'discarded', items: 2 });
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n), posts);

  assert.equal(sweepAbandonedImports(db, NOW), 0); // nothing left to do
  assert.deepEqual(state(db, recent), { status: 'staged', items: 2 });
});

test('a real staged import is swept once it is a week old, and is no longer staged afterwards', async () => {
  const db = createTestDb();
  const path = writeExport([{ code: 'A', savedAt: 100 }]);
  const id = await stageImport(db, [{ path, name: basename(path) }]);

  assert.equal(sweepAbandonedImports(db), 0); // staged just now, with the real clock
  assert.equal(getPreview(db, id).newCount, 1);

  const stagedAt = (db.prepare('SELECT staged_at FROM imports WHERE id = ?').get(id) as { staged_at: number }).staged_at;
  assert.equal(sweepAbandonedImports(db, stagedAt + 7 * DAY + 1), 1);
  assert.deepEqual(state(db, id), { status: 'discarded', items: 0 });
  assert.equal(listImports(db)[0].status, 'discarded');
  assert.throws(() => getPreview(db, id), ConflictError);
});

test('clearImportsDir deletes leftover uploads and nothing else', () => {
  const dir = join(tempDir(), 'imports');
  assert.equal(clearImportsDir(dir), 0); // no such directory yet
  assert.equal(existsSync(dir), false); // and it is not created

  mkdirSync(join(dir, 'keep-me'), { recursive: true });
  writeFileSync(join(dir, 'keep-me', 'inside.json'), '{}');
  for (const name of ['1792000000000-0-saved_posts.json', '1792000000000-1-a b.json', '.hidden'])
    writeFileSync(join(dir, name), '[]');

  assert.equal(clearImportsDir(dir), 3);
  assert.deepEqual(readdirSync(dir), ['keep-me']);
  assert.deepEqual(readdirSync(join(dir, 'keep-me')), ['inside.json']);
  assert.equal(clearImportsDir(dir), 0); // idempotent
});
