import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Database } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { normalizedQueryKey } from '../../shared/query.ts';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import type { LibraryQuery } from '../../shared/types.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { getTriageResume, saveTriagePosition } from '../src/library/triage.ts';
import { buildTestApp, createTestDb, makeParsedPost } from './helpers.ts';

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

/**
 * Five unwatched posts T1..T5 saved at 100..500, every one with labels A and B; newest saved first (the default) the
 * list is T5, T4, T3, T2, T1.
 */
function seed(db: Database) {
  const ids = [1, 2, 3, 4, 5].map((n) =>
    insertParsedPost(db, makeParsedPost({ shortcode: `T${n}`, savedAt: n * 100 }), { importId: null, source: 'export' }),
  );
  const addLabel = db.prepare('INSERT INTO labels (name, color, created_at) VALUES (?, ?, 0)');
  const A = Number(addLabel.run('A', '#ef4444').lastInsertRowid);
  const B = Number(addLabel.run('B', '#3b82f6').lastInsertRowid);
  const tag = db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)');
  for (const id of ids) for (const label of [A, B]) tag.run(id, label);
  const [t1, t2, t3, t4, t5] = ids;
  return { t1, t2, t3, t4, t5, A, B };
}

const watch = (db: Database, id: number) => db.prepare('UPDATE posts SET watched_at = 1000 WHERE id = ?').run(id);
const query = (over: Partial<LibraryQuery> = {}): LibraryQuery => ({ ...DEFAULT_QUERY, ...over });
const save = (db: Database, q: LibraryQuery, postId: number, now = 5000) => saveTriagePosition(db, normalizedQueryKey(q), postId, now);

test('nothing saved for a filter: no resume', () => {
  const db = createTestDb();
  seed(db);
  assert.equal(getTriageResume(db, query()), null);
});

test('the saved post still in the list: resume there, at its place in the list as it is now', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t3, 4242);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t3, index: 2, updatedAt: 4242 });
  // A post before it was watched since: it is now one place higher up.
  watch(db, s.t5);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t3, index: 1, updatedAt: 4242 });
});

test('the saved post watched since (so gone from Unwatched): resume at the next later post still in the list', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t3);
  watch(db, s.t3);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t2, index: 2, updatedAt: 5000 });
  watch(db, s.t2);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t1, index: 2, updatedAt: 5000 }, 'and past every one gone with it');
});

test('"later" is in the filter\'s own order', () => {
  const db = createTestDb();
  const s = seed(db);
  const oldestFirst = query({ sort: 'saved_asc' }); // T1, T2, T3, T4, T5
  save(db, oldestFirst, s.t3);
  watch(db, s.t3);
  assert.deepEqual(getTriageResume(db, oldestFirst), { postId: s.t4, index: 2, updatedAt: 5000 });
});

test('the last post of the list saved, and gone from it since: no resume', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t1);
  assert.equal(getTriageResume(db, query())?.postId, s.t1, 'resumable while it is there');
  watch(db, s.t1);
  assert.equal(getTriageResume(db, query()), null);
});

test('the saved post deleted from the library: its position goes with it (cascade), and there is no resume', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t3);
  db.prepare('DELETE FROM posts WHERE id = ?').run(s.t3);
  const left = db.prepare('SELECT count(*) AS n FROM triage_positions').get() as { n: number };
  assert.equal(left.n, 0);
  assert.equal(getTriageResume(db, query()), null);
});

test('a resume point that is the first post is no resume (starting from the top is the same)', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t5);
  assert.equal(getTriageResume(db, query()), null);
  // Saved on the second post, and the first was watched since: the saved post is first now.
  save(db, query(), s.t4);
  watch(db, s.t5);
  assert.equal(getTriageResume(db, query()), null);
});

test('one position per filter: saving again replaces it, and another filter keeps its own', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t3, 100);
  save(db, query(), s.t2, 200);
  save(db, query({ view: 'all' }), s.t4, 300);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t2, index: 3, updatedAt: 200 });
  assert.deepEqual(getTriageResume(db, query({ view: 'all' })), { postId: s.t4, index: 1, updatedAt: 300 });
  const rows = db.prepare('SELECT count(*) AS n FROM triage_positions').get() as { n: number };
  assert.equal(rows.n, 2);
});

/** The app over the five-post seed; closed when the test ends. */
async function setup(t: TestContext) {
  const ctx = await buildTestApp();
  t.after(() => ctx.app.close());
  return { ...ctx, s: seed(ctx.db) };
}
const get = (app: FastifyInstance, url: string) => app.inject({ url, headers: HOST });
const put = (app: FastifyInstance, payload: object, headers: Record<string, string> = WRITE) =>
  app.inject({ method: 'PUT', url: '/api/triage/position', headers, payload });

test('PUT and GET /api/triage/position round-trip through the normalized key (labels=3,1 and labels=1,3 are one filter)', async (t) => {
  const { app, s } = await setup(t);
  assert.equal((await get(app, `/api/triage/position?labels=${s.A},${s.B}`)).body, 'null', 'nothing saved yet');

  const saved = await put(app, { query: `labels=${s.B},${s.A}`, postId: s.t3 });
  assert.equal(saved.statusCode, 204);
  assert.equal(saved.body, '');

  const res = await get(app, `/api/triage/position?labels=${s.A},${s.B}`);
  assert.equal(res.statusCode, 200);
  const resume = res.json() as { postId: number; index: number; updatedAt: number };
  assert.equal(resume.postId, s.t3);
  assert.equal(resume.index, 2);
  assert.ok(Math.abs(resume.updatedAt - Date.now() / 1000) < 60, 'stamped now, in unix seconds');

  // A leading "?" is fine; another filter has nothing saved.
  assert.equal((await put(app, { query: `?labels=${s.A},${s.B}&view=all`, postId: s.t2 })).statusCode, 204);
  assert.equal((await get(app, `/api/triage/position?view=all&labels=${s.B},${s.A}`)).json().postId, s.t2);
  assert.equal((await get(app, `/api/triage/position?labels=${s.A}`)).body, 'null');
  assert.equal((await get(app, '/api/triage/position')).body, 'null');
});

test('PUT /api/triage/position: an unknown post is a 404, a malformed body a 400, and it is a write like any other', async (t) => {
  const { app, s } = await setup(t);
  const unknown = await put(app, { query: '', postId: 99_999 });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().code, 'NOT_FOUND');

  for (const payload of [{ query: '' }, { postId: s.t1 }, { query: '', postId: '3' }, { query: '', postId: 0 }, { query: 1, postId: s.t1 }, { query: '', postId: s.t1, extra: 1 }])
    assert.equal((await put(app, payload)).statusCode, 400, JSON.stringify(payload));

  assert.equal((await put(app, { query: '', postId: s.t1 }, HOST)).statusCode, 403, 'without the CSRF header');
  assert.equal((await get(app, '/api/triage/position')).body, 'null', 'none of those saved anything');
});

test('the saved post put in the Trash since: resume at the next later post, as for one watched', () => {
  const db = createTestDb();
  const s = seed(db);
  save(db, query(), s.t3);
  db.prepare('UPDATE posts SET trashed_at = 2000 WHERE id = ?').run(s.t3);
  assert.deepEqual(getTriageResume(db, query()), { postId: s.t2, index: 2, updatedAt: 5000 });
});
