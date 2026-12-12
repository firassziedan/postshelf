import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { PostCard, PostDetail } from '../../shared/types.ts';
import { buildTestApp, lockLibrary, seedBulk, seedLibrary, tempDir } from './helpers.ts';

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };
const NEW_LABEL = { name: 'Funny', color: '#3b82f6' };

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Page = { total: number; offset: number; items: PostCard[] };

/** A running app over the six-post seed library; closed when the test ends. */
async function setup(t: TestContext, opts: Parameters<typeof buildTestApp>[0] = {}) {
  const ctx = await buildTestApp(opts);
  t.after(() => ctx.app.close());
  return { ...ctx, ids: seedLibrary(ctx.db) };
}

const get = (app: FastifyInstance, url: string) => app.inject({ url, headers: HOST });
const send = (app: FastifyInstance, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: WRITE, payload });
const page = async (app: FastifyInstance, query: string) => (await get(app, `/api/posts?${query}`)).json() as Page;
const codes = async (app: FastifyInstance, query: string) => (await page(app, query)).items.map((p) => p.shortcode);
const bulk = (app: FastifyInstance, selector: object, action: object) =>
  send(app, 'POST', '/api/bulk', { selector, action });

test('health', async (t) => {
  const { app } = await setup(t);
  const res = await get(app, '/api/health');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
});

test('host allow-list', async (t) => {
  const { app } = await setup(t);
  const status = async (host: string, url = '/api/health') => (await app.inject({ url, headers: { host } })).statusCode;

  const res = await app.inject({ url: '/api/health', headers: { host: 'evil.com' } });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'Unexpected Host header', code: 'FORBIDDEN' });

  for (const host of ['evil.com:4317', '127.0.0.1', '127.0.0.1:9999', 'localhost.evil.com:4317', '127.0.0.1:4317.evil.com'])
    assert.equal(await status(host), 403, host);
  for (const host of ['127.0.0.1:4317', 'localhost:4317', 'LOCALHOST:4317']) assert.equal(await status(host), 200, host);

  // The check covers every request: unknown paths, and writes that carry all the other credentials.
  assert.equal(await status('evil.com', '/nope'), 403);
  const write = { method: 'POST', url: '/api/labels', payload: NEW_LABEL } as const;
  assert.equal((await app.inject({ ...write, headers: { ...WRITE, host: 'evil.com' } })).statusCode, 403);
});

test('mutations need the custom header and an allowed origin', async (t) => {
  const { app } = await setup(t);
  const body = { name: 'Funny', color: '#3b82f6' };
  const h = { host: '127.0.0.1:4317' };
  const create = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/labels', headers, payload: body });
  assert.equal((await create(h)).statusCode, 403);
  assert.equal((await create({ ...h, 'x-requested-by': 'postshelf', origin: 'http://evil.example' })).statusCode, 403);
  assert.equal((await create({ ...h, 'x-requested-by': 'postshelf', origin: 'http://127.0.0.1:4317' })).statusCode, 201);
});

test('the write guard covers every method, rejects odd values and spares reads', async (t) => {
  const { app, ids } = await setup(t);
  const attempts: [Method, string, object | undefined][] = [
    ['POST', '/api/labels', { name: 'A', color: '#3b82f6' }],
    ['PATCH', `/api/posts/${ids.p1}`, { watched: true }],
    ['PUT', `/api/posts/${ids.p1}/labels/${ids.L2}`, undefined],
    ['DELETE', `/api/labels/${ids.L}`, undefined],
    ['POST', '/api/bulk', { selector: { ids: [] }, action: { type: 'watched', value: true } }],
    ['POST', '/api/imports/1/discard', undefined],
  ];
  const rejected: Record<string, string>[] = [
    { ...HOST },
    { ...HOST, 'x-requested-by': 'someone-else' },
    { ...HOST, 'x-requested-by': 'postshelf', origin: 'null' },
    { ...HOST, 'x-requested-by': 'postshelf', origin: 'http://127.0.0.1:4318' },
  ];
  for (const [method, url, payload] of attempts)
    for (const headers of rejected) {
      const res = await app.inject({ method, url, headers, payload });
      assert.equal(res.statusCode, 403, `${method} ${url} ${JSON.stringify(headers)}`);
    }
  // Nothing above got through.
  assert.equal((await get(app, '/api/labels')).json().length, 2);
  assert.equal(((await get(app, `/api/posts/${ids.p1}`)).json() as PostDetail).watched, false);

  // The dev server's origin is allowed; a client without an Origin (curl) only needs the header; reads need neither.
  const patch = { method: 'PATCH', url: `/api/posts/${ids.p1}`, payload: { watched: true } } as const;
  assert.equal((await app.inject({ ...patch, headers: { ...WRITE, origin: 'http://localhost:5173' } })).statusCode, 200);
  const foreignRead = { url: '/api/health', headers: { ...HOST, origin: 'http://evil.example' } };
  assert.equal((await app.inject(foreignRead)).statusCode, 200);
});

test('a cross-site request never reaches the API, not even a read; the app itself can still be opened from a link', async (t) => {
  const webDistDir = tempDir();
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><div id="root"></div>');
  const { app } = await setup(t, { config: { webDistDir } });
  const from = (site?: string) => (site === undefined ? HOST : { ...HOST, 'sec-fetch-site': site });
  for (const url of ['/api/health', '/api/posts?q=pasta&offset=60000', '/api/posts/ids', '/api/counts']) {
    const res = await app.inject({ url, headers: from('cross-site') });
    assert.equal(res.statusCode, 403, url);
    assert.deepEqual(res.json(), { error: 'Cross-site request', code: 'FORBIDDEN' });
  }
  const write = { method: 'POST', url: '/api/labels', payload: NEW_LABEL } as const;
  assert.equal((await app.inject({ ...write, headers: { ...WRITE, 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
  // The app's own requests, typed URLs and clients that send no such header (curl) are unaffected.
  for (const site of ['same-origin', 'same-site', 'none', undefined])
    assert.equal((await app.inject({ url: '/api/health', headers: from(site) })).statusCode, 200, String(site));
  assert.equal((await app.inject({ url: '/', headers: from('cross-site') })).statusCode, 200, 'a link to the dashboard');
});

test('GET /api/posts', async (t) => {
  const { app, ids } = await setup(t);
  const res = await get(app, '/api/posts?view=all&limit=2');
  assert.equal(res.statusCode, 200);
  const first = res.json() as Page;
  assert.equal(first.total, 6);
  assert.equal(first.offset, 0);
  assert.deepEqual(first.items.map((p) => p.shortcode), ['P6', 'P5']);

  assert.deepEqual(await codes(app, 'view=all&limit=2&offset=4'), ['P2', 'P1']);
  assert.equal((await page(app, '')).total, 4); // the default view is unwatched, without P4 (watched) and P5 (removed)
  assert.equal((await page(app, `view=all&labels=${ids.L}`)).total, 2);
  assert.deepEqual(await codes(app, `view=all&folder=${ids.F}`), ['P3']);
  assert.deepEqual(await codes(app, `view=all&q=${encodeURIComponent('طبخ')}`), ['P2']);

  const invalid = ['offset=-1', 'offset=1.5', 'offset=abc', 'limit=abc', 'limit=', 'limit=1e3', 'offset=99999999999999999999'];
  for (const bad of invalid) {
    const r = await get(app, `/api/posts?${bad}`);
    assert.equal(r.statusCode, 400, bad);
    assert.equal(r.json().code, 'VALIDATION');
  }
});

test('limit is clamped to 1..500 and defaults to 200', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  seedBulk(db, 600);
  const size = async (query: string) => (await page(app, `view=all&${query}`)).items.length;
  assert.equal(await size('limit=9999'), 500);
  assert.equal(await size('limit=500'), 500);
  assert.equal(await size(''), 200);
  assert.equal(await size('limit=0'), 1);
  assert.equal(await size('limit=-7'), 1);
  assert.equal(await size('limit=3&offset=598'), 2);
});

test('search text that looks like FTS syntax never fails the request', async (t) => {
  const { app } = await setup(t);
  for (const q of ['"', '*', '-foo', 'a OR b', '(', 'NEAR(', "'", 'c++', '"quoted', 'x AND', '\u0000']) {
    const res = await get(app, `/api/posts?view=all&q=${encodeURIComponent(q)}`);
    assert.equal(res.statusCode, 200, JSON.stringify(q));
    assert.ok(Array.isArray(res.json().items));
  }
  assert.equal((await page(app, 'view=all&q=' + encodeURIComponent('c++'))).total, 1);
});

test('GET /api/posts/:idOrShortcode', async (t) => {
  const { app, ids } = await setup(t);
  const byId = (await get(app, `/api/posts/${ids.p2}`)).json() as PostDetail;
  assert.equal(byId.shortcode, 'P2');
  assert.deepEqual(byId.hashtags, ['food', 'طبخ']);
  assert.deepEqual((await get(app, '/api/posts/P2')).json(), byId);
  for (const key of ['999', 'p2', 'NOPE', '0']) {
    const res = await get(app, `/api/posts/${key}`);
    assert.equal(res.statusCode, 404, key);
    assert.equal(res.json().code, 'NOT_FOUND');
  }
});

test('PATCH /api/posts/:id validates', async (t) => {
  const { app, ids } = await setup(t);
  const patch = (id: string | number, payload?: object) => send(app, 'PATCH', `/api/posts/${id}`, payload);

  const ok = await patch(ids.p1, { watched: true });
  assert.equal(ok.statusCode, 200);
  const watched = ok.json() as PostDetail;
  assert.equal(watched.watched, true);
  assert.notEqual(watched.watchedAt, null);
  assert.equal((await patch(ids.p1, { watched: false })).json().watched, false);

  const noted = (await patch(ids.p1, { note: 'remember the zucchini' })).json() as PostDetail;
  assert.equal(noted.note, 'remember the zucchini');
  assert.equal((await page(app, 'view=all&q=zucchini')).total, 1);
  assert.equal((await patch(ids.p1, {})).statusCode, 200);

  // Wrong types are rejected, not coerced; unknown fields are rejected, not dropped.
  const wrong = [{ watched: 'yes' }, { watched: 'true' }, { watched: 1 }, { note: 5 }, { note: null }, { other: 1 }];
  for (const payload of [...wrong, { watched: true, id: 9 }]) {
    const res = await patch(ids.p1, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal(res.json().code, 'VALIDATION');
  }
  assert.equal((await patch(ids.p1)).statusCode, 400);
  assert.equal((await patch(ids.p1, [] as unknown as object)).statusCode, 400);
  // The route id must be a positive whole number, or the update would silently match nothing.
  for (const id of ['P1', '0', '-1', '1.5', '1e2', '007', '%20', '99999999999999999999'])
    assert.equal((await patch(id, { watched: true })).statusCode, 400, id);
  assert.equal((await patch(999, { watched: true })).statusCode, 404);
  // None of the rejected requests changed anything.
  assert.equal(((await get(app, `/api/posts/${ids.p1}`)).json() as PostDetail).watched, false);
});

test('label and folder links', async (t) => {
  const { app, ids } = await setup(t);
  const detail = async (id: number) => (await get(app, `/api/posts/${id}`)).json() as PostDetail;
  const label = (post: number | string, id: number | string) => `/api/posts/${post}/labels/${id}`;
  const folder = (post: number | string, id: number | string) => `/api/posts/${post}/folders/${id}`;

  assert.equal((await send(app, 'PUT', label(ids.p3, ids.L))).statusCode, 204);
  assert.equal((await send(app, 'PUT', label(ids.p3, ids.L))).statusCode, 204);
  assert.deepEqual((await detail(ids.p3)).labelIds, [ids.L]);
  assert.equal((await send(app, 'DELETE', label(ids.p3, ids.L))).statusCode, 204);
  assert.deepEqual((await detail(ids.p3)).labelIds, []);

  assert.equal((await send(app, 'PUT', folder(ids.p1, ids.F))).statusCode, 204);
  assert.deepEqual((await detail(ids.p1)).folderIds, [ids.F]);
  assert.equal((await send(app, 'DELETE', folder(ids.p1, ids.F))).statusCode, 204);
  assert.deepEqual((await detail(ids.p1)).folderIds, []);

  // Unknown targets are 404 (the whole link is rejected), malformed ids 400.
  for (const url of [label(ids.p1, 999), label(999, 1), folder(ids.p1, 999), folder(999, 1)])
    for (const method of ['PUT', 'DELETE'] as const) {
      const res = await send(app, method, url);
      assert.equal(res.statusCode, 404, `${method} ${url}`);
      assert.equal(res.json().code, 'NOT_FOUND');
    }
  for (const url of [label('x', 1), label(1, 'x'), label(1, 0), folder(1, -1), folder(1.5, 1)])
    assert.equal((await send(app, 'PUT', url)).statusCode, 400, url);
});

test('labels over HTTP', async (t) => {
  const { app } = await setup(t);
  const created = await send(app, 'POST', '/api/labels', { name: '  Funny  ', color: '#8b5cf6' });
  assert.equal(created.statusCode, 201);
  const label = created.json() as { id: number; name: string; color: string };
  assert.deepEqual({ name: label.name, color: label.color }, { name: 'Funny', color: '#8b5cf6' });
  const names = (await get(app, '/api/labels')).json().map((l: { name: string }) => l.name);
  assert.deepEqual(names, ['Funny', 'Recipes', 'Travel']);

  const create = async (payload: object) => (await send(app, 'POST', '/api/labels', payload)).statusCode;
  assert.equal(await create({ name: 'funny', color: '#ef4444' }), 409);
  assert.equal(await create({ name: 'Odd', color: '#123456' }), 400);
  assert.equal(await create({ name: '   ', color: '#ef4444' }), 400);
  assert.equal(await create({ name: 'No colour' }), 400);
  assert.equal(await create({ name: 7, color: '#ef4444' }), 400);

  const renamed = await send(app, 'PATCH', `/api/labels/${label.id}`, { name: 'Hilarious' });
  assert.deepEqual(renamed.json(), { id: label.id, name: 'Hilarious', color: '#8b5cf6' });
  assert.equal((await send(app, 'PATCH', `/api/labels/${label.id}`, { name: 'Recipes' })).statusCode, 409);
  assert.equal((await send(app, 'PATCH', '/api/labels/999', { name: 'Z' })).statusCode, 404);
  assert.equal((await send(app, 'PATCH', '/api/labels/abc', { name: 'Z' })).statusCode, 400);

  assert.equal((await send(app, 'DELETE', `/api/labels/${label.id}`)).statusCode, 204);
  assert.equal((await send(app, 'DELETE', `/api/labels/${label.id}`)).statusCode, 404);
  assert.equal((await send(app, 'DELETE', '/api/labels/abc')).statusCode, 400);
});

test('folders over HTTP', async (t) => {
  const { app } = await setup(t);
  const created = await send(app, 'POST', '/api/folders', { name: 'Gym', emoji: '🏋️' });
  assert.equal(created.statusCode, 201);
  const folder = created.json() as { id: number; name: string; emoji: string | null; position: number };
  assert.deepEqual(
    { name: folder.name, emoji: folder.emoji, position: folder.position },
    { name: 'Gym', emoji: '🏋️', position: 1 },
  );
  const names = (await get(app, '/api/folders')).json().map((f: { name: string }) => f.name);
  assert.deepEqual(names, ['Watch later', 'Gym']);

  const create = async (payload: object) => (await send(app, 'POST', '/api/folders', payload)).statusCode;
  assert.equal(await create({ name: 'gym' }), 409);
  assert.equal(await create({}), 400);
  assert.equal(await create({ name: 'X', emoji: 5 }), 400);
  assert.equal(await create({ name: 'Plain', emoji: null }), 201);

  const url = `/api/folders/${folder.id}`;
  const moved = await send(app, 'PATCH', url, { emoji: null, position: 0 });
  assert.deepEqual(moved.json(), { id: folder.id, name: 'Gym', emoji: null, position: 0 });
  for (const payload of [{ position: -1 }, { position: 1.5 }, { position: '2' }, { color: 'red' }])
    assert.equal((await send(app, 'PATCH', url, payload)).statusCode, 400, JSON.stringify(payload));
  assert.equal((await send(app, 'PATCH', '/api/folders/999', { name: 'Z' })).statusCode, 404);

  assert.equal((await send(app, 'DELETE', url)).statusCode, 204);
  assert.equal((await send(app, 'DELETE', url)).statusCode, 404);
});

test('bulk over a query', async (t) => {
  const { app, ids } = await setup(t);
  const everything = { query: { view: 'all' }, excludeIds: [] };
  const res = await bulk(app, everything, { type: 'watched', value: true });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { affected: 5 }); // P4 was already watched
  assert.equal((await get(app, '/api/counts')).json().watched, 6);

  // Filters and unticked posts: the reels are P1, P4, P5 and P1 is left out.
  const reels = {
    view: 'all',
    kinds: ['reel'],
    q: '',
    labelIds: [],
    folderId: null,
    savedFrom: null,
    savedTo: null,
    isPrivate: null,
    sort: 'saved_asc',
  };
  const labelled = await bulk(app, { query: reels, excludeIds: [ids.p1] }, { type: 'addLabel', labelId: ids.L2 });
  assert.deepEqual(labelled.json(), { affected: 2 });
  assert.deepEqual((await codes(app, `view=all&labels=${ids.L2}`)).sort(), ['P2', 'P4', 'P5']);
});

test('bulk over the Downloaded view and over a private filter', async (t) => {
  const { app, db, ids } = await setup(t);
  db.prepare("UPDATE posts SET download_state = 'done' WHERE id IN (?, ?)").run(ids.p1, ids.p2);
  db.prepare('UPDATE posts SET owner_is_private = 1 WHERE id IN (?, ?)').run(ids.p2, ids.p3);
  const watch = { type: 'watched', value: true };
  const affected = async (query: object, excludeIds: number[] = []) =>
    (await bulk(app, { query, excludeIds }, watch)).json();

  assert.deepEqual(await affected({ view: 'downloaded' }, [ids.p1]), { affected: 1 }); // P2
  assert.deepEqual(await affected({ view: 'all', isPrivate: true }), { affected: 1 }); // P3: P2 is watched by now
  assert.deepEqual(await affected({ view: 'all', isPrivate: false }), { affected: 0 }); // nobody is marked public
});

test('the Downloaded view, the private filter and the new fields over HTTP', async (t) => {
  const { app, db, ids } = await setup(t);
  const set = (id: number, assignment: string) => db.prepare(`UPDATE posts SET ${assignment} WHERE id = ?`).run(id);
  set(ids.p1, "download_state = 'done', download_bytes = 2048, downloaded_at = 1700000500");
  set(ids.p2, 'owner_is_private = 1');
  set(ids.p3, 'owner_is_private = 0');

  assert.deepEqual(await codes(app, 'view=downloaded'), ['P1']);
  assert.deepEqual(await codes(app, 'view=all&private=1'), ['P2']);
  assert.deepEqual(await codes(app, 'view=all&private=0'), ['P3']);

  const counts = (await get(app, '/api/counts')).json();
  assert.deepEqual([counts.downloaded, counts.downloadedBytes], [1, 2048]);
  const detail = (await get(app, '/api/posts/P1')).json() as PostDetail;
  assert.deepEqual([detail.downloadBytes, detail.downloadedAt, detail.takenAt], [2048, 1700000500, null]);
});

test('bulk over a list of ids', async (t) => {
  const { app, ids } = await setup(t);
  const two = { ids: [ids.p1, ids.p3] };
  const add = await bulk(app, two, { type: 'addToFolder', folderId: ids.F });
  assert.deepEqual(add.json(), { affected: 1 }); // P3 was already in the folder
  const remove = await bulk(app, two, { type: 'removeFromFolder', folderId: ids.F });
  assert.deepEqual(remove.json(), { affected: 2 });
  const none = await bulk(app, { ids: [] }, { type: 'removeLabel', labelId: ids.L });
  assert.deepEqual(none.json(), { affected: 0 });
});

test('bulk bodies are validated and a bad one changes nothing', async (t) => {
  const { app, ids } = await setup(t);
  const all = { query: { view: 'all' }, excludeIds: [] };
  const watch = { type: 'watched', value: true };
  const queryWith = (fields: object) => ({ query: { view: 'all', ...fields }, excludeIds: [] });
  const bodies: [string, object][] = [
    ['no body fields', {}],
    ['no action', { selector: all }],
    ['no selector', { action: watch }],
    ['unknown view', { selector: queryWith({ view: 'bogus' }), action: watch }],
    ['unknown sort', { selector: queryWith({ sort: 'random' }), action: watch }],
    ['unknown kind', { selector: queryWith({ kinds: ['story'] }), action: watch }],
    ['unknown query field', { selector: queryWith({ evil: 1 }), action: watch }],
    ['text for isPrivate', { selector: queryWith({ isPrivate: 'yes' }), action: watch }],
    ['string label ids', { selector: queryWith({ labelIds: ['1'] }), action: watch }],
    ['missing excludeIds', { selector: { query: { view: 'all' } }, action: watch }],
    ['text excludeIds', { selector: { query: { view: 'all' }, excludeIds: 'none' }, action: watch }],
    ['string ids', { selector: { ids: ['1'] }, action: watch }],
    ['fractional ids', { selector: { ids: [1.5] }, action: watch }],
    ['ids with a query', { selector: { ids: [1], ...all }, action: watch }],
    ['unknown action', { selector: all, action: { type: 'delete' } }],
    ['text for watched', { selector: all, action: { type: 'watched', value: 'true' } }],
    ['label action without labelId', { selector: all, action: { type: 'addLabel' } }],
    ['label action with folderId', { selector: all, action: { type: 'addLabel', folderId: ids.F } }],
    ['string labelId', { selector: all, action: { type: 'addLabel', labelId: String(ids.L) } }],
    ['folder action without folderId', { selector: all, action: { type: 'addToFolder' } }],
  ];
  for (const [what, body] of bodies) {
    const res = await send(app, 'POST', '/api/bulk', body);
    assert.equal(res.statusCode, 400, what);
    assert.equal(res.json().code, 'VALIDATION', what);
  }
  assert.equal((await bulk(app, all, { type: 'addLabel', labelId: 999 })).statusCode, 404);
  assert.equal((await bulk(app, all, { type: 'removeFromFolder', folderId: 999 })).statusCode, 404);
  assert.equal((await bulk(app, { ids: [Number.MAX_SAFE_INTEGER * 4] }, watch)).statusCode, 400);

  const counts = (await get(app, '/api/counts')).json();
  assert.equal(counts.watched, 1);
  assert.equal(counts.labels[ids.L2], 1);
  assert.equal(counts.folders[ids.F], 1);
});

test('GET /api/counts', async (t) => {
  const { app, ids } = await setup(t);
  assert.deepEqual((await get(app, '/api/counts')).json(), {
    total: 6,
    unwatched: 4, // P5 is removed from Instagram, so it is in Removed but not in Unwatched
    watched: 1,
    removed: 1,
    downloaded: 0,
    downloadedBytes: 0,
    trashed: 0,
    labels: { [ids.L]: 2, [ids.L2]: 1 },
    folders: { [ids.F]: 1 },
  });
});

test('SPA fallback only outside /api', async (t) => {
  const webDistDir = tempDir();
  mkdirSync(join(webDistDir, 'assets'));
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><title>IG</title><div id="root"></div>');
  writeFileSync(join(webDistDir, 'assets', 'app.js'), 'export const x = 1;');
  const { app } = await setup(t, { config: { webDistDir } });

  for (const url of ['/', '/folders/x', '/?view=all']) {
    const res = await get(app, url);
    assert.equal(res.statusCode, 200, url);
    assert.match(String(res.headers['content-type']), /^text\/html/);
    assert.match(res.body, /<div id="root">/);
  }
  const asset = await get(app, '/assets/app.js');
  assert.equal(asset.statusCode, 200);
  assert.equal(asset.body, 'export const x = 1;');

  // A missing asset (an old build's chunk, asked for by a tab left open) is a 404 too, never the app shell.
  const missing = ['/api/nope', '/api/posts/x/y', '/api', '/api/', '/assets/app-0ld4a5h.js', '/assets/', '/assets'];
  for (const url of missing) {
    const res = await get(app, url);
    assert.equal(res.statusCode, 404, url);
    assert.deepEqual(res.json(), { error: 'Not found', code: 'NOT_FOUND' });
  }
  // Only the folder itself: a client-side route that merely starts with its name is still the app.
  assert.equal((await get(app, '/assetsx')).statusCode, 200);
  // Only reads fall back to the app; an unknown write stays a JSON 404.
  const unknownWrite = await send(app, 'POST', '/folders/x');
  assert.equal(unknownWrite.statusCode, 404);
  assert.equal(unknownWrite.json().code, 'NOT_FOUND');
  // The host check still applies to the app itself.
  assert.equal((await app.inject({ url: '/', headers: { host: 'evil.com' } })).statusCode, 403);
});

test('the assets answer the same whether the lock is on or off: they are outside its guard (A11)', async (t) => {
  const webDistDir = tempDir();
  mkdirSync(join(webDistDir, 'assets'));
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(webDistDir, 'assets', 'app.js'), 'export const x = 1;');
  const { app, db } = await setup(t, { config: { webDistDir } });
  const answers = async () =>
    Promise.all(
      ['/assets/app.js', '/assets/app-0ld4a5h.js'].map(async (url) => {
        const { statusCode, headers, body } = await get(app, url);
        return { url, statusCode, cacheControl: headers['cache-control'], body };
      }),
    );
  const unlocked = await answers();
  assert.deepEqual(unlocked.map((a) => a.statusCode), [200, 404]);
  await lockLibrary(db);
  assert.equal((await get(app, '/api/posts')).statusCode, 401, 'the lock is on');
  assert.deepEqual(await answers(), unlocked);
});

test('without a built web app every unknown path is a JSON 404', async (t) => {
  const { app } = await setup(t);
  for (const url of ['/', '/folders/x', '/api/nope']) {
    const res = await get(app, url);
    assert.equal(res.statusCode, 404, url);
    assert.equal(res.json().code, 'NOT_FOUND');
  }
});

test('errors leave as { error, code }, and unexpected ones do not leak', async (t) => {
  const { app, db } = await setup(t);
  const post = (contentType: string, payload: string) =>
    app.inject({ method: 'POST', url: '/api/labels', headers: { ...WRITE, 'content-type': contentType }, payload });
  const malformed = await post('application/json', '{"name":');
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().code, 'BAD_REQUEST');
  const unsupported = await post('application/xml', '<name>x</name>');
  assert.equal(unsupported.statusCode, 415);
  assert.equal(unsupported.json().code, 'BAD_REQUEST');

  db.close(); // makes every query fail with a database error
  const res = await get(app, '/api/counts');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.json(), { error: 'Internal server error', code: 'INTERNAL' });
});

test('every response forbids framing and sniffing', async (t) => {
  const webDistDir = tempDir();
  mkdirSync(join(webDistDir, 'assets'));
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(webDistDir, 'assets', 'app.js'), 'export const x = 1;');
  const { app } = await setup(t, { config: { webDistDir } });

  const responses = {
    'the app': await get(app, '/'),
    'a client-side route': await get(app, '/folders/x'),
    'an asset': await get(app, '/assets/app.js'),
    'an API read': await get(app, '/api/health'),
    'an API 404': await get(app, '/api/nope'),
    'a created label': await send(app, 'POST', '/api/labels', NEW_LABEL),
    'an invalid body': await send(app, 'POST', '/api/labels', {}),
    'a 204': await send(app, 'DELETE', '/api/labels/1'),
    'a wrong Host (403)': await app.inject({ url: '/api/health', headers: { host: 'evil.com' } }),
    'a missing header (403)': await app.inject({ method: 'POST', url: '/api/labels', headers: HOST, payload: NEW_LABEL }),
  };
  const statuses = Object.values(responses).map((r) => r.statusCode);
  assert.deepEqual(statuses, [200, 200, 200, 200, 404, 201, 400, 204, 403, 403]);
  for (const [what, res] of Object.entries(responses)) {
    assert.equal(res.headers['x-frame-options'], 'DENY', what);
    assert.equal(res.headers['content-security-policy'], "frame-ancestors 'none'", what);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', what);
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin', what);
  }
});

test('POST /api/bulk puts posts in the Trash and restores them; the views and counts follow', async (t) => {
  const { app, ids } = await setup(t);
  const trash = await bulk(app, { ids: [ids.p1, ids.p2] }, { type: 'trash', value: true });
  assert.equal(trash.statusCode, 200);
  assert.deepEqual(trash.json(), { affected: 2 });
  assert.deepEqual((await codes(app, 'view=trash')).sort(), ['P1', 'P2']);
  assert.ok(!(await codes(app, 'view=all')).includes('P1'));
  assert.equal((await get(app, '/api/counts')).json().trashed, 2);
  for (const value of ['true', 1, null]) {
    const res = await bulk(app, { ids: [ids.p1] }, { type: 'trash', value });
    assert.equal(res.statusCode, 400, String(value));
  }
  const restore = await bulk(app, { query: { view: 'trash' }, excludeIds: [ids.p2] }, { type: 'trash', value: false });
  assert.equal(restore.statusCode, 200, restore.body);
  assert.deepEqual(await codes(app, 'view=trash'), ['P2']);
  assert.equal((await get(app, '/api/counts')).json().trashed, 1);
});
