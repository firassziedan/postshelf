import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { PostDetail, ProfileList } from '../../shared/types.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { buildTestApp, makeParsedPost, seedLibrary } from './helpers.ts';

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

/** The seed library plus a third post of chef_ali, so chef_ali has a profile. */
async function setup(t: TestContext) {
  const ctx = await buildTestApp({});
  t.after(() => ctx.app.close());
  const ids = seedLibrary(ctx.db);
  const p7 = insertParsedPost(
    ctx.db,
    makeParsedPost({ shortcode: 'P7', savedAt: 700, ownerUsername: 'chef_ali', ownerName: 'علي' }),
    { importId: null, source: 'export' },
  );
  return { ...ctx, ids: { ...ids, p7 } };
}
const get = (app: FastifyInstance, url: string) => app.inject({ url, headers: HOST });

test('GET /api/profiles lists the accounts with 3 or more saved posts; limit must be a positive whole number', async (t) => {
  const { app } = await setup(t);
  const all = (await get(app, '/api/profiles')).json() as ProfileList;
  assert.equal(all.total, 1);
  assert.equal(all.profiles[0]?.username, 'chef_ali');
  assert.equal(all.profiles[0]?.count, 3);
  assert.equal(((await get(app, '/api/profiles?limit=1')).json() as ProfileList).profiles.length, 1);
  for (const bad of ['0', '-1', 'x', '1.5']) assert.equal((await get(app, `/api/profiles?limit=${bad}`)).statusCode, 400, bad);
});

test('GET /api/profiles/:username gives the numbers, or 404 for an account with no saved post', async (t) => {
  const { app } = await setup(t);
  const res = await get(app, '/api/profiles/chef_ali');
  assert.equal(res.statusCode, 200);
  // The newest post's name (P7's), the same one the list gives.
  assert.deepEqual(res.json(), { username: 'chef_ali', name: 'علي', count: 3, watched: 0 });
  assert.equal(((await get(app, '/api/profiles')).json() as ProfileList).profiles[0]?.name, 'علي');
  assert.equal((await get(app, '/api/profiles/nobody')).statusCode, 404);
});

test("a post's details say how many of its account's posts are saved", async (t) => {
  const { app, ids } = await setup(t);
  assert.equal(((await get(app, `/api/posts/${ids.p7}`)).json() as PostDetail).ownerPostCount, 3);
});

test('the account filter works in the list URL and in a select-all bulk action', async (t) => {
  const { app, ids } = await setup(t);
  const listed = (await get(app, '/api/posts/ids?view=all&account=chef_ali')).json() as { ids: number[] };
  assert.deepEqual(listed.ids, [ids.p7, ids.p5, ids.p2]);
  const res = await app.inject({
    method: 'POST',
    url: '/api/bulk',
    headers: WRITE,
    payload: {
      selector: { query: { view: 'all', owner: 'chef_ali' }, excludeIds: [ids.p7] },
      action: { type: 'watched', value: true },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().affected, 2);
  const empty = await app.inject({
    method: 'POST',
    url: '/api/bulk',
    headers: WRITE,
    payload: { selector: { query: { owner: '' }, excludeIds: [] }, action: { type: 'watched', value: true } },
  });
  assert.equal(empty.statusCode, 400);
});
