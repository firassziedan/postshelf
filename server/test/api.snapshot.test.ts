import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { PostCard } from '../../shared/types.ts';
import { buildTestApp, seedBulk, seedLibrary } from './helpers.ts';

// The list snapshot: every id a query matches, in its order, and the cards for any slice of those ids.

const HOST = { host: '127.0.0.1:4317' };

async function setup(t: TestContext) {
  const ctx = await buildTestApp();
  t.after(() => ctx.app.close());
  return { ...ctx, ids: seedLibrary(ctx.db) };
}

const get = (app: FastifyInstance, url: string, headers: Record<string, string> = {}) =>
  app.inject({ url, headers: { ...HOST, ...headers } });
const snapshot = async (app: FastifyInstance, query: string) =>
  ((await get(app, `/api/posts/ids?${query}`)).json() as { ids: number[] }).ids;
const cards = async (app: FastifyInstance, ids: (number | string)[]) =>
  ((await get(app, `/api/posts/cards?ids=${ids.join(',')}`)).json() as { items: PostCard[] }).items;
const listed = async (app: FastifyInstance, query: string) =>
  ((await get(app, `/api/posts?${query}&limit=500`)).json() as { items: PostCard[] }).items;

test('GET /api/posts/ids lists every matching post in the order GET /api/posts pages through them', async (t) => {
  const { app, ids } = await setup(t);
  const res = await get(app, '/api/posts/ids');
  assert.equal(res.statusCode, 200);
  // The default view is unwatched (P4 is watched, P5 is removed from Instagram), newest saved first.
  assert.deepEqual(res.json(), { ids: [ids.p6, ids.p3, ids.p2, ids.p1] });

  const queries = [
    'view=all',
    'view=all&sort=saved_asc',
    'view=all&sort=owner_asc',
    'view=watched',
    'view=removed',
    `view=all&labels=${ids.L}`,
    `view=all&folder=${ids.F}`,
    `view=all&q=${encodeURIComponent('طبخ')}`,
    'view=all&kinds=reel',
    'view=all&q=nothing-matches-this',
    // An unknown view or sort reads as the default, exactly as GET /api/posts does.
    'view=bogus&sort=random',
  ];
  for (const query of queries)
    assert.deepEqual(await snapshot(app, query), (await listed(app, query)).map((c) => c.id), query);
});

test('GET /api/posts/ids returns every id at once, however long the list', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  seedBulk(db, 1_200);
  const all = await snapshot(app, 'view=all');
  assert.equal(all.length, 1_200);
  assert.equal(new Set(all).size, 1_200);
  // Offsets and limits are not part of a snapshot.
  assert.equal((await snapshot(app, 'view=all&offset=1000&limit=5')).length, 1_200);
});

test('GET /api/posts/cards answers in the order asked, and leaves out posts that are gone', async (t) => {
  const { app, ids } = await setup(t);
  assert.deepEqual((await cards(app, [ids.p3, ids.p1, ids.p6])).map((c) => c.shortcode), ['P3', 'P1', 'P6']);
  assert.deepEqual((await cards(app, [ids.p2, 999_999, ids.p1])).map((c) => c.shortcode), ['P2', 'P1']);
  // The same cards the list endpoint gives, field for field.
  const fromList = await listed(app, 'view=all');
  assert.deepEqual(await cards(app, fromList.map((c) => c.id)), fromList);
  // A watched or removed post is still a card: a snapshot can hold posts that no longer match its view.
  assert.deepEqual((await cards(app, [ids.p4, ids.p5])).map((c) => [c.watched, c.removed]), [
    [true, false],
    [false, true],
  ]);
});

test('GET /api/posts/cards takes 1 to 500 positive whole ids and refuses anything else', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  seedBulk(db, 600);
  const status = async (query: string) => (await get(app, `/api/posts/cards${query}`)).statusCode;

  const bad = ['', '?', '?ids=', '?ids=1,,2', '?ids=0', '?ids=-1', '?ids=1.5', '?ids=abc', '?ids=1e2', '?ids=007', '?ids=%201', '?ids=1,', '?ids=99999999999999999999'];
  for (const query of bad) {
    const res = await get(app, `/api/posts/cards${query}`);
    assert.equal(res.statusCode, 400, query);
    assert.equal(res.json().code, 'VALIDATION', query);
  }
  const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(',');
  assert.equal(await status(`?ids=${ids(501)}`), 400);
  const res = await get(app, `/api/posts/cards?ids=${ids(500)}`);
  assert.equal(res.statusCode, 200);
  assert.equal((res.json() as { items: PostCard[] }).items.length, 500);
});

test('the snapshot routes keep the Host check and the response headers of every route', async (t) => {
  const { app, ids } = await setup(t);
  for (const url of ['/api/posts/ids', `/api/posts/cards?ids=${ids.p1}`]) {
    assert.equal((await app.inject({ url, headers: { host: 'evil.com' } })).statusCode, 403, url);
    const res = await get(app, url);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['x-frame-options'], 'DENY', url);
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin', url);
  }
  // A post is still found by its shortcode or id next to the two fixed paths.
  assert.equal((await get(app, '/api/posts/P2')).json().id, ids.p2);
  assert.equal((await get(app, `/api/posts/${ids.p2}`)).json().shortcode, 'P2');
});
