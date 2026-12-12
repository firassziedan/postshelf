import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/connection.ts';
import {
  commitImport,
  discardImport,
  getPreview,
  insertParsedPost,
  listImports,
  stageImport,
} from '../src/import/importer.ts';
import { ExportFormatError } from '../src/import/parseExport.ts';
import { ConflictError, NotFoundError } from '../src/library/errors.ts';
import { buildSearchText } from '../src/text/normalize.ts';
import { createTestDb, makeParsedPost, tempDir, writeExport } from './helpers.ts';
import type { ExportItem } from './helpers.ts';

const fx = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const file = (path: string) => ({ path, name: basename(path) });
const count = (db: Database, table: string) =>
  Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
const post = (db: Database, code: string) =>
  db.prepare('SELECT * FROM posts WHERE shortcode = ?').get(code) as Record<string, unknown>;
const removedAt = (db: Database, code: string) => post(db, code).removed_at;
const stage = (db: Database, items: ExportItem[]) => stageImport(db, [file(writeExport(items))]);

/** Stages, previews and commits an export, the way the UI does. */
async function importItems(db: Database, items: ExportItem[], opts: { now?: number } = {}) {
  const id = await stage(db, items);
  const preview = getPreview(db, id);
  const result = commitImport(db, id, { backupsDir: tempDir(), ...opts });
  return { id, preview, result };
}

const A = { code: 'A', savedAt: 100 };
const B = { code: 'B', savedAt: 200 };
const C = { code: 'C', savedAt: 300 };
const D = { code: 'D', savedAt: 400 };

/** A library holding A=100, B=200, C=300, D=400. */
async function seededLibrary() {
  const db = createTestDb();
  await importItems(db, [A, B, C, D]);
  return db;
}

test('first import: preview then commit', async () => {
  const db = createTestDb();
  const id = await stage(db, [
    { ...A, caption: 'Hello #World', owner: 'someone', tags: ['world'] },
    B,
    C,
  ]);
  const p = getPreview(db, id);
  assert.equal(p.importId, id);
  assert.deepEqual(p.filenames, ['saved_posts.json']);
  assert.equal(p.itemsInFile, 3);
  assert.equal(p.unreadable, 0);
  assert.equal(p.duplicatesInFile, 0);
  assert.equal(p.newCount, 3);
  assert.equal(p.alreadyPresent, 0);
  assert.equal(p.toMarkRemoved, 0);
  assert.equal(p.toRestore, 0);
  assert.equal(p.newestSavedAt, 300);
  assert.equal(p.overlapRatio, null);
  assert.equal(p.removalSkippedReason, 'first_import');
  assert.equal(count(db, 'posts'), 0, 'previewing adds nothing');

  const backupsDir = tempDir();
  const r = commitImport(db, id, { backupsDir, now: 5000 });
  assert.equal(r.added, 3);
  assert.equal(r.markedRemoved, 0);
  assert.equal(r.restored, 0);
  assert.equal(r.committedAt, 5000);
  assert.ok(r.backupPath !== null && existsSync(r.backupPath));
  assert.equal(r.backupPath.startsWith(backupsDir), true);
  assert.equal(r.newCount, 3);

  assert.equal(count(db, 'posts'), 3);
  assert.equal(count(db, 'import_items'), 0, 'staged items are cleared on commit');
  const a = post(db, 'A');
  assert.equal(a.url, 'https://www.instagram.com/p/A/');
  assert.equal(a.kind, 'post');
  assert.equal(a.caption, 'Hello #World');
  assert.equal(a.owner_username, 'someone');
  assert.equal(a.saved_at, 100);
  assert.equal(a.source, 'export');
  assert.equal(a.first_import_id, id);
  assert.equal(a.removed_at, null);
  assert.equal(a.watched_at, null);
  assert.equal(a.note, '');
  assert.equal(a.search_text, buildSearchText({
    caption: 'Hello #World',
    ownerUsername: 'someone',
    ownerName: 'someone',
    hashtags: ['world'],
    note: '',
  }));
  assert.equal(JSON.parse(a.raw_export as string).fbid, 'fbid-A');
  assert.deepEqual(
    db.prepare('SELECT tag FROM post_hashtags WHERE post_id = ?').all(a.id as number).map((t) => t.tag),
    ['world'],
  );
  const fts = db.prepare('SELECT rowid FROM posts_fts_words WHERE posts_fts_words MATCH ?').all('hello');
  assert.deepEqual(fts.map((row) => row.rowid), [a.id]);

  const imp = db.prepare('SELECT * FROM imports WHERE id = ?').get(id) as Record<string, unknown>;
  assert.equal(imp.status, 'committed');
  assert.equal(imp.committed_at, 5000);
  assert.equal(imp.added, 3);
  assert.equal(imp.backup_path, r.backupPath);

  const backup = openDatabase(r.backupPath);
  assert.equal(count(backup, 'posts'), 0, 'the backup holds the library as it was before the commit');
  backup.close();
});

test('re-importing the same file changes nothing', async () => {
  const db = createTestDb();
  const items = [
    { ...A, caption: 'one', owner: 'u' },
    { ...B, caption: 'two' },
    C,
  ];
  const path = writeExport(items);
  const first = await stageImport(db, [file(path)]);
  commitImport(db, first, { backupsDir: tempDir() });
  const snapshot = () => db.prepare('SELECT * FROM posts ORDER BY id').all().map((row) => ({ ...row }));
  const before = snapshot();

  const second = await stageImport(db, [file(path)]);
  const p = getPreview(db, second);
  assert.equal(p.newCount, 0);
  assert.equal(p.alreadyPresent, 3);
  assert.equal(p.toMarkRemoved, 0);
  assert.equal(p.toRestore, 0);
  assert.equal(p.savedDatesToFix, 0);
  assert.equal(p.overlapRatio, 1);
  assert.equal(p.removalSkippedReason, null);
  const r = commitImport(db, second, { backupsDir: tempDir() });
  assert.equal(r.added, 0);
  assert.equal(r.markedRemoved, 0);
  assert.equal(r.restored, 0);
  assert.equal(r.backupPath, null, 'nothing changed, so no backup was taken');
  assert.deepEqual(snapshot(), before);
});

test('existing posts are never overwritten by a later export', async () => {
  const db = createTestDb();
  await importItems(db, [{ ...A, caption: 'original', owner: 'first' }]);
  await importItems(db, [{ ...A, savedAt: 150, caption: 'changed', owner: 'second' }]);
  const a = post(db, 'A');
  assert.equal(a.caption, 'original');
  assert.equal(a.owner_username, 'first');
  assert.equal(a.saved_at, 100);
});

/** Adds a post the way a sync does: dated with the moment the sync ran. */
const synced = (db: Database, code: string, syncedAt: number) =>
  insertParsedPost(db, makeParsedPost({ shortcode: code, savedAt: syncedAt }), { importId: null, source: 'sync' });

test('a post a sync added gets the saved date from the file; its note, watched state and labels stay', async () => {
  const db = createTestDb();
  const id = synced(db, 'A', 9_000);
  db.prepare("UPDATE posts SET note = 'keep', watched_at = 5 WHERE id = ?").run(id);
  const { preview, result } = await importItems(db, [A, B]);
  assert.equal(preview.alreadyPresent, 1);
  assert.equal(preview.savedDatesToFix, 1);
  assert.equal(result.savedDatesFixed, 1);
  assert.notEqual(result.backupPath, null, 'changing dates is a change: a backup is taken');
  const a = post(db, 'A');
  assert.equal(a.saved_at, 100);
  assert.equal(a.note, 'keep');
  assert.equal(a.watched_at, 5);
  assert.equal(a.source, 'sync');

  const again = await importItems(db, [A, B]);
  assert.equal(again.preview.savedDatesToFix, 0, 'once fixed, the same file has nothing more to fix');
  assert.equal(again.result.backupPath, null);
});

test('a dates-only import still marks removals the way its preview said', async () => {
  const db = await seededLibrary();
  synced(db, 'S', 9_000); // newer than anything in the file, so not a removal candidate before or after
  const { preview, result } = await importItems(db, [A, B, D, { code: 'S', savedAt: 250 }]);
  assert.equal(preview.toMarkRemoved, 1);
  assert.equal(result.markedRemoved, 1);
  assert.equal(preview.savedDatesToFix, 1);
  assert.equal(result.savedDatesFixed, 1);
  assert.notEqual(removedAt(db, 'C'), null);
  assert.equal(removedAt(db, 'S'), null);
  assert.equal(post(db, 'S').saved_at, 250);
});

test('a removed post a sync added is restored and re-dated', async () => {
  const db = createTestDb();
  const id = synced(db, 'A', 9_000);
  db.prepare('UPDATE posts SET removed_at = 1 WHERE id = ?').run(id);
  const { result } = await importItems(db, [A]);
  assert.equal(result.restored, 1);
  assert.equal(result.savedDatesFixed, 1);
  assert.equal(post(db, 'A').saved_at, 100);
});

test('missing posts saved before the newest export item are marked removed; newer ones are not', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, C]);
  const p = getPreview(db, id);
  assert.equal(p.itemsInFile, 2);
  assert.equal(p.newCount, 0);
  assert.equal(p.alreadyPresent, 2);
  assert.equal(p.newestSavedAt, 300);
  assert.equal(p.toMarkRemoved, 1);
  assert.equal(p.overlapRatio, 2 / 3);
  assert.equal(p.removalSkippedReason, null);
  assert.equal(removedAt(db, 'B'), null, 'previewing marks nothing');

  const r = commitImport(db, id, { backupsDir: tempDir(), now: 7000 });
  assert.equal(r.markedRemoved, 1);
  assert.equal(removedAt(db, 'B'), 7000);
  assert.equal(removedAt(db, 'D'), null, 'saved after the newest item of the export');
  assert.equal(removedAt(db, 'A'), null);
  assert.equal(removedAt(db, 'C'), null);
});

test('an older export cannot flag newer saves', async () => {
  const db = await seededLibrary();
  await importItems(db, [A, B]); // newest item 200: C and D were saved later
  for (const code of ['A', 'B', 'C', 'D']) assert.equal(removedAt(db, code), null, code);
});

test('low overlap skips removal marking', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, { code: 'X', savedAt: 300 }]);
  const p = getPreview(db, id);
  assert.equal(p.removalSkippedReason, 'low_overlap');
  assert.equal(p.overlapRatio, 1 / 3);
  assert.equal(p.toMarkRemoved, 0);
  assert.equal(p.newCount, 1);
  const r = commitImport(db, id, { backupsDir: tempDir() });
  assert.equal(r.added, 1);
  assert.equal(r.markedRemoved, 0);
  for (const code of ['A', 'B', 'C', 'D', 'X']) assert.equal(removedAt(db, code), null, code);
});

test('exactly 50% overlap is enough to mark removals', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, B, { code: 'X', savedAt: 400 }]); // base A..D, overlap {A,B}
  const p = getPreview(db, id);
  assert.equal(p.overlapRatio, 0.5);
  assert.equal(p.removalSkippedReason, null);
  assert.equal(p.toMarkRemoved, 2);
  commitImport(db, id, { backupsDir: tempDir(), now: 9 });
  assert.deepEqual(['A', 'B', 'C', 'D'].map((code) => removedAt(db, code)), [null, null, 9, 9]);
});

test('a post that reappears is restored', async () => {
  const db = await seededLibrary();
  await importItems(db, [A, C]); // B is no longer saved
  assert.notEqual(removedAt(db, 'B'), null);

  const id = await stage(db, [A, B, C]);
  const p = getPreview(db, id);
  assert.equal(p.toRestore, 1);
  assert.equal(p.newCount, 0);
  assert.equal(p.toMarkRemoved, 0);
  const r = commitImport(db, id, { backupsDir: tempDir() });
  assert.equal(r.restored, 1);
  assert.equal(removedAt(db, 'B'), null);
  assert.equal(removedAt(db, 'D'), null);
});

test('a post that stays missing keeps its original removal time', async () => {
  const db = await seededLibrary();
  await importItems(db, [A, C], { now: 111 }); // B removed at 111
  await importItems(db, [A, C], { now: 222 }); // B is already removed and no longer counts
  assert.equal(removedAt(db, 'B'), 111);
});

test('user data survives removal and restore', async () => {
  const db = await seededLibrary();
  const a = post(db, 'A');
  const aId = a.id as number;
  db.prepare('UPDATE posts SET watched_at = 1234, note = ?, note_updated_at = 99 WHERE id = ?').run('keep', aId);
  const labelId = Number(
    db.prepare("INSERT INTO labels (name, color, created_at) VALUES ('later', '#ef4444', 1)").run().lastInsertRowid,
  );
  const folderId = Number(
    db.prepare("INSERT INTO folders (name, position, created_at) VALUES ('f', 1, 1)").run().lastInsertRowid,
  );
  db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)').run(aId, labelId);
  db.prepare('INSERT INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, 5)').run(folderId, aId);
  const userData = () => {
    const row = post(db, 'A');
    return {
      watched: row.watched_at,
      note: row.note,
      noteUpdatedAt: row.note_updated_at,
      searchText: row.search_text,
      labels: db.prepare('SELECT label_id FROM post_labels WHERE post_id = ?').all(aId).map((r) => r.label_id),
      folders: db.prepare('SELECT folder_id FROM folder_posts WHERE post_id = ?').all(aId).map((r) => r.folder_id),
    };
  };
  const before = userData();
  assert.deepEqual(before.labels, [labelId]);
  assert.deepEqual(before.folders, [folderId]);

  await importItems(db, [B, C, D]); // A is gone from Instagram (3 of 4 overlap)
  assert.notEqual(removedAt(db, 'A'), null);
  assert.deepEqual(userData(), before);

  await importItems(db, [A, B, C, D]); // and back again
  assert.equal(removedAt(db, 'A'), null);
  assert.deepEqual(userData(), before);
});

test('duplicate shortcodes inside one file count once', async () => {
  const db = createTestDb();
  const id = await stage(db, [A, A]);
  const p = getPreview(db, id);
  assert.equal(p.itemsInFile, 2);
  assert.equal(p.duplicatesInFile, 1);
  assert.equal(p.newCount, 1);
  assert.equal(commitImport(db, id, { backupsDir: tempDir() }).added, 1);
  assert.equal(count(db, 'posts'), 1);
});

test('several files form one import and overlaps count as duplicates', async () => {
  const db = createTestDb();
  const first = writeExport([A, B]);
  const second = writeExport([B, C]);
  const id = await stageImport(db, [
    { path: first, name: 'saved_posts_1.json' },
    { path: second, name: 'saved_posts_2.json' },
  ]);
  const p = getPreview(db, id);
  assert.deepEqual(p.filenames, ['saved_posts_1.json', 'saved_posts_2.json']);
  assert.equal(p.itemsInFile, 4);
  assert.equal(p.duplicatesInFile, 1);
  assert.equal(p.newCount, 3);
  assert.equal(commitImport(db, id, { backupsDir: tempDir() }).added, 3);
});

test('unreadable items are counted and skipped', async () => {
  const db = createTestDb();
  const id = await stageImport(db, [file(fx('labelvalues.json'))]);
  const p = getPreview(db, id);
  assert.equal(p.itemsInFile, 4);
  assert.equal(p.unreadable, 1);
  assert.equal(p.newCount, 3);
  assert.equal(commitImport(db, id, { backupsDir: tempDir() }).added, 3);
  assert.equal(post(db, 'EmptyOwner1').owner_username, null);
  assert.equal(post(db, 'EmptyOwner1').caption, '');
});

test('a non-export file leaves nothing behind', async () => {
  const db = createTestDb();
  await assert.rejects(stageImport(db, [file(fx('not_saved_posts.json'))]), ExportFormatError);
  assert.equal(count(db, 'imports'), 0);
  assert.equal(count(db, 'import_items'), 0);
});

test('a truncated export leaves nothing behind', async () => {
  const db = createTestDb();
  await assert.rejects(stageImport(db, [file(fx('truncated.json'))]), ExportFormatError);
  assert.equal(count(db, 'imports'), 0);
  assert.equal(count(db, 'import_items'), 0);

  // A long export that is cut off after thousands of good items: those items were already staged.
  const items = Array.from({ length: 4500 }, (_, i) => ({ code: `P${i}`, savedAt: i + 1 }));
  const whole = writeExport(items);
  const cut = join(tempDir(), 'cut.json');
  writeFileSync(cut, readFileSync(whole, 'utf8').slice(0, -40));
  const changesBefore = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  await assert.rejects(stageImport(db, [file(cut)]), ExportFormatError);
  const changesAfter = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  assert.ok(changesAfter - changesBefore >= 4000, 'staged rows were written before the failure');
  assert.equal(count(db, 'imports'), 0);
  assert.equal(count(db, 'import_items'), 0);
  assert.equal(count(db, 'posts'), 0);
});

test('one bad file discards every file of the import', async () => {
  const db = await seededLibrary();
  const good = writeExport(Array.from({ length: 2100 }, (_, i) => ({ code: `G${i}`, savedAt: i + 1 })));
  const importsBefore = count(db, 'imports');
  await assert.rejects(
    stageImport(db, [file(good), file(fx('not_saved_posts.json'))]),
    ExportFormatError,
  );
  assert.equal(count(db, 'imports'), importsBefore);
  assert.equal(count(db, 'import_items'), 0);
  assert.equal(count(db, 'posts'), 4);
  for (const code of ['A', 'B', 'C', 'D']) assert.equal(removedAt(db, code), null);
});

test('a missing file leaves nothing behind', async () => {
  const db = createTestDb();
  await assert.rejects(stageImport(db, [{ path: fx('does_not_exist.json'), name: 'x.json' }]), {
    code: 'ENOENT',
  });
  assert.equal(count(db, 'imports'), 0);
});

test('a file with no importable items is rejected', async () => {
  const db = await seededLibrary();
  const path = join(tempDir(), 'saved_posts.json');
  writeFileSync(path, JSON.stringify([{ timestamp: 1, label_values: [] }]));
  await assert.rejects(stageImport(db, [file(path)]), ExportFormatError);
  assert.equal(count(db, 'imports'), 1);
  assert.equal(count(db, 'import_items'), 0);
});

test('commit refuses a non-staged import; discard marks discarded and clears items', async () => {
  const db = createTestDb();
  const backupsDir = tempDir();
  const id = await stage(db, [A, B]);
  commitImport(db, id, { backupsDir });
  assert.throws(() => commitImport(db, id, { backupsDir }), ConflictError);
  assert.equal(readdirSync(backupsDir).length, 1, 'a refused commit takes no backup');
  assert.equal(count(db, 'posts'), 2);
  assert.throws(() => getPreview(db, id), ConflictError);
  assert.throws(() => discardImport(db, id), ConflictError);

  const other = await stage(db, [C]);
  assert.equal(count(db, 'import_items'), 1);
  discardImport(db, other);
  assert.equal(count(db, 'import_items'), 0);
  assert.equal(db.prepare('SELECT status FROM imports WHERE id = ?').get(other)?.status, 'discarded');
  assert.throws(() => commitImport(db, other, { backupsDir }), ConflictError);
  assert.doesNotThrow(() => discardImport(db, other), 'discarding twice is harmless');
  assert.equal(count(db, 'posts'), 2);
});

test('discarding an import while it is being staged stops the staging for good', async () => {
  const db = await seededLibrary();
  const big = writeExport(Array.from({ length: 4500 }, (_, i) => ({ code: `P${i}`, savedAt: i + 1 })));
  const importsBefore = count(db, 'imports');
  db.exec(`CREATE TABLE staged_writes (shortcode TEXT);
    CREATE TRIGGER log_writes AFTER INSERT ON import_items
    BEGIN INSERT INTO staged_writes VALUES (new.shortcode); END`);
  const staging = stageImport(db, [file(big)]);
  const id = listImports(db)[0].id; // the row exists as soon as stageImport is called
  assert.equal(listImports(db)[0].status, 'staging');
  discardImport(db, id);
  await assert.rejects(staging, ConflictError);
  assert.equal(count(db, 'imports'), importsBefore + 1);
  assert.equal(listImports(db)[0].status, 'discarded');
  assert.equal(count(db, 'import_items'), 0);
  assert.equal(count(db, 'staged_writes'), 0, 'nothing was staged after the discard');
  assert.throws(() => commitImport(db, id, { backupsDir: tempDir() }), ConflictError);
});

test('a discard that lands during the last batch still ends discarded and empty', async () => {
  const db = createTestDb();
  db.exec(`CREATE TRIGGER discard_midway AFTER INSERT ON import_items
    BEGIN UPDATE imports SET status = 'discarded' WHERE id = new.import_id; END`);
  await assert.rejects(stage(db, [A, B, C]), ConflictError);
  assert.equal(count(db, 'imports'), 1);
  assert.equal(listImports(db)[0].status, 'discarded');
  assert.equal(count(db, 'import_items'), 0);
});

test('commit of a discarded import changes nothing', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, C]); // would flag B as removed
  discardImport(db, id);
  const backupsDir = tempDir();
  assert.throws(() => commitImport(db, id, { backupsDir }), ConflictError);
  assert.equal(removedAt(db, 'B'), null);
  assert.equal(count(db, 'posts'), 4);
  assert.equal(count(db, 'import_items'), 0);
  assert.equal(listImports(db)[0].status, 'discarded');
  assert.deepEqual(readdirSync(backupsDir), [], 'a refused commit takes no backup');
});

test('a commit whose import is discarded mid-way rolls back completely', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, C, { code: 'NEW', savedAt: 350 }]); // flags B, adds NEW
  db.exec(`CREATE TRIGGER discard_midway AFTER INSERT ON posts WHEN new.shortcode = 'NEW'
    BEGIN UPDATE imports SET status = 'discarded' WHERE id = new.first_import_id; END`);
  assert.throws(() => commitImport(db, id, { backupsDir: tempDir() }), ConflictError);
  assert.equal(count(db, 'posts'), 4);
  assert.equal(removedAt(db, 'B'), null);
  assert.equal(count(db, 'import_items'), 3);
  assert.equal(listImports(db)[0].status, 'staged');
  assert.equal(db.isTransaction, false);
});

test('unknown imports are reported as not found', () => {
  const db = createTestDb();
  assert.throws(() => getPreview(db, 99), NotFoundError);
  assert.throws(() => commitImport(db, 99, { backupsDir: tempDir() }), NotFoundError);
  assert.throws(() => discardImport(db, 99), NotFoundError);
});

test('a failed commit changes nothing', async () => {
  const db = await seededLibrary();
  const id = await stage(db, [A, C, { code: 'NEW', savedAt: 350 }]);
  db.exec(`CREATE TRIGGER fail_new BEFORE INSERT ON posts WHEN new.shortcode = 'NEW'
    BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  assert.throws(() => commitImport(db, id, { backupsDir: tempDir() }), /boom/);
  assert.equal(count(db, 'posts'), 4);
  assert.equal(removedAt(db, 'B'), null);
  assert.equal(db.prepare('SELECT status FROM imports WHERE id = ?').get(id)?.status, 'staged');
  assert.equal(count(db, 'import_items'), 3);
  assert.equal(db.isTransaction, false);
});

test('listImports returns newest first', async () => {
  const db = createTestDb();
  const first = await importItems(db, [A, B]);
  const second = await stage(db, [C]);
  discardImport(db, second);
  const third = await stage(db, [D]);
  const list = listImports(db);
  assert.deepEqual(list.map((i) => i.id), [third, second, first.id]);
  assert.deepEqual(list.map((i) => i.status), ['staged', 'discarded', 'committed']);
  const committed = list[2];
  assert.deepEqual(committed.filenames, ['saved_posts.json']);
  assert.equal(committed.added, 2);
  assert.equal(committed.markedRemoved, 0);
  assert.equal(committed.restored, 0);
  assert.equal(committed.committedAt, first.result.committedAt);
  assert.equal(typeof committed.stagedAt, 'number');
  assert.ok(list.every((i) => typeof i.startedAt === 'number'), 'every import says when it was started');
  assert.equal(list[1].committedAt, null);
  assert.equal(list[1].added, null);
});
