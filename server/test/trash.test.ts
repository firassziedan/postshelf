import assert from 'node:assert/strict';
import { basename } from 'node:path';
import type { Database } from 'node:sqlite';
import { beforeEach, test } from 'node:test';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import type { LibraryQuery, LibraryView } from '../../shared/types.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { commitImport, stageImport } from '../src/import/importer.ts';
import { applyBulk } from '../src/library/bulk.ts';
import { getSidebarCounts } from '../src/library/counts.ts';
import { ValidationError } from '../src/library/errors.ts';
import { listIdsQuery, listPosts, selectPostIds } from '../src/library/query.ts';
import { createTestDb, seedBulk, seedLibrary, tempDir, writeExport } from './helpers.ts';

// The Trash (migration v6): a trashed post leaves every view but Trash and every count, Restore brings it back, and
// neither an import nor a sync re-adds or restores it, since its row stays.

let db: Database;
let s: ReturnType<typeof seedLibrary>;
beforeEach(() => {
  db = createTestDb();
  s = seedLibrary(db);
});

const ascending = (a: number, b: number) => a - b;
const inView = (view: LibraryView, q: Partial<LibraryQuery> = {}) =>
  selectPostIds(db, { ...DEFAULT_QUERY, view, ...q }).sort(ascending);
const trashedAt = (id: number) =>
  (db.prepare('SELECT trashed_at AS t FROM posts WHERE id = ?').get(id) as { t: number | null }).t;
const trash = (ids: number[], value = true, now = 5000) => applyBulk(db, { ids }, { type: 'trash', value }, now).affected;

test('a trashed post leaves every view but Trash, and Restore brings it back', () => {
  const { p1, p2, p3, p4, p5, p6 } = s;
  // p4 is watched, p5 removed from Instagram (seedLibrary).
  assert.equal(trash([p1, p4, p5]), 3);
  assert.deepEqual(inView('trash'), [p1, p4, p5].sort(ascending));
  assert.deepEqual(inView('all'), [p2, p3, p6].sort(ascending));
  assert.deepEqual(inView('unwatched'), [p2, p3, p6].sort(ascending)); // p5 is removed, so it was never in it
  assert.deepEqual(inView('watched'), []);
  assert.deepEqual(inView('removed'), []);
  // A label or folder filter, or a search, leaves it out too: they narrow the view, which already does.
  assert.deepEqual(inView('all', { labelIds: [s.L] }), [p2]);
  assert.deepEqual(inView('trash', { labelIds: [s.L] }), [p1]);
  assert.deepEqual(listPosts(db, { ...DEFAULT_QUERY, view: 'trash' }, 0, 10).total, 3);

  assert.equal(trash([p1, p4], false), 2);
  assert.deepEqual(inView('trash'), [p5]);
  assert.deepEqual(inView('all'), [p1, p2, p3, p4, p6].sort(ascending));
  assert.equal(trashedAt(p1), null);
  // The rest of the post is as it was: still watched, still labelled.
  assert.deepEqual(inView('watched'), [p4]);
  assert.deepEqual(inView('all', { labelIds: [s.L] }), [p1, p2].sort(ascending));
});

test('trashing counts only the posts it changes, and keeps when a post first went to the Trash', () => {
  const { p1, p2 } = s;
  assert.equal(trash([p1], true, 5000), 1);
  assert.equal(trash([p1, p2], true, 6000), 1);
  assert.deepEqual([trashedAt(p1), trashedAt(p2)], [5000, 6000]);
  assert.equal(trash([p1, p2, 99_999], false), 2);
  assert.equal(trash([p1, p2], false), 0);
});

test('select all in a view trashes what the view matches minus the unticked, and Restore all empties the Trash', () => {
  const { p2, p3, p6 } = s;
  const r = applyBulk(db, { query: { ...DEFAULT_QUERY, view: 'unwatched' }, excludeIds: [p2] }, { type: 'trash', value: true });
  assert.equal(r.affected, 3); // p1, p3, p6 (p4 is watched, p5 removed from Instagram)
  assert.equal(inView('trash').length, 3);
  assert.ok(inView('trash').includes(p3) && inView('trash').includes(p6));
  const back = applyBulk(db, { query: { ...DEFAULT_QUERY, view: 'trash' }, excludeIds: [] }, { type: 'trash', value: false });
  assert.equal(back.affected, 3);
  assert.deepEqual(inView('trash'), []);
});

test('a trash action that is not true or false is refused before anything is written', () => {
  assert.throws(
    () => applyBulk(db, { ids: [s.p1] }, { type: 'trash', value: 'yes' } as unknown as { type: 'trash'; value: boolean }),
    ValidationError,
  );
  assert.equal(trashedAt(s.p1), null);
});

test('the sidebar counts leave the Trash out, and count it on its own', () => {
  const before = getSidebarCounts(db);
  assert.equal(before.trashed, 0);
  db.prepare("UPDATE posts SET download_state = 'done', download_bytes = 700 WHERE id IN (?, ?)").run(s.p4, s.p6);
  const downloaded = getSidebarCounts(db);
  // p1 (labelled L), p4 (watched, downloaded), p5 (removed), p3 (in folder F).
  trash([s.p1, s.p4, s.p5, s.p3]);
  const after = getSidebarCounts(db);
  assert.deepEqual(after, {
    total: before.total - 4,
    unwatched: before.unwatched - 2, // p5 was removed, so it was not in unwatched to begin with
    watched: before.watched - 1,
    removed: before.removed - 1,
    downloaded: downloaded.downloaded - 1,
    downloadedBytes: downloaded.downloadedBytes - 700,
    trashed: 4,
    labels: { ...before.labels, [s.L]: before.labels[s.L]! - 1 },
    folders: { ...before.folders, [s.F]: 0 },
  });
  // And each count is the size of its view.
  assert.equal(after.total, inView('all').length);
  assert.equal(after.unwatched, inView('unwatched').length);
  assert.equal(after.trashed, inView('trash').length);
  assert.equal(after.labels[s.L], inView('all', { labelIds: [s.L] }).length);
});

test('a re-import neither brings back nor restores a trashed post', async () => {
  const fresh = createTestDb();
  const stageAndCommit = async (codes: string[]) => {
    const path = writeExport(codes.map((code, i) => ({ code, savedAt: 100 * (i + 1) })));
    const id = await stageImport(fresh, [{ path, name: basename(path) }]);
    return commitImport(fresh, id, { backupsDir: tempDir() });
  };
  await stageAndCommit(['A', 'B']);
  const idOf = (code: string) => (fresh.prepare('SELECT id FROM posts WHERE shortcode = ?').get(code) as { id: number }).id;
  applyBulk(fresh, { ids: [idOf('A')] }, { type: 'trash', value: true }, 5000);
  await stageAndCommit(['A', 'B', 'C']);
  assert.equal((fresh.prepare('SELECT count(*) AS n FROM posts WHERE shortcode = ?').get('A') as { n: number }).n, 1);
  assert.equal((fresh.prepare('SELECT trashed_at AS t FROM posts WHERE shortcode = ?').get('A') as { t: number }).t, 5000);
  assert.deepEqual(
    selectPostIds(fresh, { ...DEFAULT_QUERY, view: 'all' }).sort(ascending),
    [idOf('B'), idOf('C')].sort(ascending),
  );
});

test('migration v6 adds trashed_at (nothing trashed), its index, and posts_list ends with it; no value changes', () => {
  const old = openDatabase(':memory:');
  assert.equal(migrate(old, undefined, MIGRATIONS.slice(0, 5)), 5);
  seedLibrary(old);
  const dump = () =>
    old
      .prepare('SELECT * FROM posts ORDER BY id')
      .all()
      .map(({ trashed_at: _t, ...row }) => ({ ...row }));
  const before = dump();
  let upgrades = 0;
  assert.equal(migrate(old, () => upgrades++), MIGRATIONS.length);
  assert.equal(upgrades, 1, 'an existing library is backed up first, as for every upgrade');
  assert.deepEqual(dump(), before);
  assert.equal((old.prepare('SELECT count(trashed_at) AS n FROM posts').get() as { n: number }).n, 0);
  const columns = (index: string) =>
    old.prepare(`SELECT name FROM pragma_index_info('${index}') ORDER BY seqno`).all().map((row) => row.name);
  assert.equal(columns('posts_list').at(-1), 'trashed_at');
  assert.deepEqual(columns('posts_trashed'), ['trashed_at']);
  assert.deepEqual(old.prepare('PRAGMA integrity_check').all().map((row) => ({ ...row })), [{ integrity_check: 'ok' }]);
});

test('every view\'s list still reads posts_list alone, and Trash reads only the trashed posts', () => {
  const big = createTestDb();
  seedBulk(big, 2_000);
  big.exec('ANALYZE');
  const plan = (q: LibraryQuery) => {
    const { sql, params } = listIdsQuery(q);
    return (big.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail).join('; ');
  };
  for (const view of ['unwatched', 'watched', 'all'] as const)
    assert.match(plan({ ...DEFAULT_QUERY, view }), /COVERING INDEX posts_list/, view);
  // The few posts Instagram removed, and the few downloaded, are found by their own indexes, as before; each of those
  // rows is then read for its trashed_at. SQLite 3.54 (Node 26.13+) may instead scan posts_list, which covers
  // removed_at too: either plan reads an index, never the table.
  assert.match(
    plan({ ...DEFAULT_QUERY, view: 'removed' }),
    /SEARCH posts USING INDEX posts_removed|SCAN posts USING COVERING INDEX posts_list/,
  );
  assert.match(plan({ ...DEFAULT_QUERY, view: 'downloaded' }), /SEARCH posts USING INDEX posts_download/);
  assert.match(plan({ ...DEFAULT_QUERY, view: 'trash' }), /posts_trashed/);
});
