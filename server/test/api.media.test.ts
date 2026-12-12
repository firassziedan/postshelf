import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BridgeResponse } from '../../shared/instagram.ts';
import type { PostDetail } from '../../shared/types.ts';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { buildTestApp, lockLibrary, makeParsedPost, serveTestApp, until } from './helpers.ts';
import { fakeCdn, JPEG_BYTES } from './support/fakeCdn.ts';
import { createFakeClock } from './support/fakeClock.ts';
import type { FakeClock } from './support/fakeClock.ts';
import { connectFakeExtension } from './support/fakeExtension.ts';
import { igAnswer, igReel, igResponder } from './support/igAnswers.ts';

// The media routes: thumbnails from the data dir, and on-demand enrichment through a fake PostShelf Bridge extension.

const CODE = 'BNtzJUdjAAB';

/** A test app holding the saved thumbnail of post CODE (its id `id`), and a way to add more posts. */
async function withThumbnail(t: TestContext) {
  const ctx = await buildTestApp();
  t.after(() => ctx.app.close());
  mkdirSync(ctx.config.thumbsDir, { recursive: true });
  writeFileSync(join(ctx.config.thumbsDir, `${CODE}.jpg`), JPEG_BYTES);
  const add = (code: string) => insertParsedPost(ctx.db, makeParsedPost({ shortcode: code }), { importId: null, source: 'export' });
  const get = (url: string, cookie?: string) =>
    ctx.app.inject({ url, headers: { host: '127.0.0.1:4317', ...(cookie ? { cookie } : {}) } });
  return { ...ctx, add, get, id: add(CODE) };
}

test('GET /api/posts/:id/thumb serves a saved thumbnail by the library id, cached for good under its versioned URL', async (t) => {
  const { db, config, add, get, id } = await withThumbnail(t);
  writeFileSync(join(config.dataDir, 'secret.jpg'), 'not a thumbnail');

  const res = await get(`/api/posts/${id}/thumb?v=1761400000`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.equal(res.headers['content-length'], String(JPEG_BYTES.length));
  assert.equal(res.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(res.rawPayload, JPEG_BYTES);

  for (const bad of ['..%2Fx', '..%2Fsecret', '..%2F..%2Flibrary.db', CODE, '0', '1.5', '-1', '%20']) {
    const refused = await get(`/api/posts/${bad}/thumb`);
    assert.equal(refused.statusCode, 400, bad);
    assert.equal(refused.json().code, 'VALIDATION', bad);
  }
  // A post with no thumbnail file, one whose code could only name a path out of the thumbs folder, and no post at all.
  const outside = add('C0UTSIDE');
  db.prepare('UPDATE posts SET shortcode = ? WHERE id = ?').run('../secret', outside);
  for (const missing of [add('BQfb1FMUQAC'), outside, 999_999]) {
    const none = await get(`/api/posts/${missing}/thumb`);
    assert.equal(none.statusCode, 404, String(missing));
    assert.equal(none.json().code, 'NOT_FOUND', String(missing));
  }
});

test('the old thumbnail address, by Instagram code, serves nothing: it is an unknown API path (A19a)', async (t) => {
  const { db, get } = await withThumbnail(t);
  const old = `/api/thumbs/${CODE}?v=1761400000`;
  const answer = async (cookie?: string) => {
    const res = await get(old, cookie);
    return [res.statusCode, res.json()];
  };
  assert.deepEqual(await answer(), [404, { error: 'Not found', code: 'NOT_FOUND' }], "the lock off: the API's 404");
  const { cookie } = await lockLibrary(db);
  assert.deepEqual(await answer(), [401, { error: 'The dashboard is locked.', code: 'LOCKED' }], 'locked out: like any API path');
  assert.deepEqual(await answer(cookie), [404, { error: 'Not found', code: 'NOT_FOUND' }], 'unlocked: no such path');
});

/** The app listening (on `clock`, the real one by default), a fake CDN, and a connected fake extension answering with `respond`. */
async function withBridge(t: TestContext, respond: (cdn: string) => (path: string) => BridgeResponse, clock?: FakeClock) {
  const cdn = await fakeCdn(t);
  const ctx = await serveTestApp(t, { clock, config: { testCdnOrigin: cdn.origin } });
  const fake = await connectFakeExtension({ port: ctx.port, token: getPairingCode(ctx.db), respond: respond(cdn.origin) });
  t.after(() => fake.close());
  const headers = { host: `127.0.0.1:${ctx.port}`, 'x-requested-by': 'postshelf' };
  const post = (url: string, h: Record<string, string> = headers) => ctx.app.inject({ method: 'POST', url, headers: h });
  const id = insertParsedPost(ctx.db, makeParsedPost({ shortcode: CODE }), { importId: null, source: 'export' });
  return { ...ctx, fake, headers, post, id, enrich: (postId: number | string = id) => post(`/api/posts/${postId}/enrich`) };
}

test('POST /api/posts/:id/enrich is refused while the user is away, and enriches the post once they are here', async (t) => {
  const s = await withBridge(t, (cdn) => igResponder([igReel(CODE, cdn, Date.now())]));

  const idle = await s.enrich();
  assert.equal(idle.statusCode, 409);
  const refusal = idle.json() as { code: string; error: string; reason: string; retryAt: number | null };
  assert.equal(refusal.code, 'IG_UNAVAILABLE');
  assert.equal(refusal.reason, 'idle');
  assert.equal(refusal.retryAt, null);
  assert.match(refusal.error, /\S/);
  assert.equal(s.fake.jobs.length, 0, 'nothing was asked of Instagram');

  assert.equal((await s.post('/api/instagram/activity')).statusCode, 204);
  const res = await s.enrich();
  assert.equal(res.statusCode, 200);
  const post = res.json() as PostDetail;
  assert.equal(post.id, s.id);
  assert.equal(post.igStatus, 'ok');
  assert.equal(post.isPrivate, true);
  assert.equal(post.mediaType, 2);
  assert.equal(typeof post.thumbVersion, 'number');
  assert.equal(post.takenAt, 1_650_000_000);
  assert.equal(post.durationS, 12.5);
  assert.equal(post.ownerUsername, 'ig_owner', 'an owner the export left empty is filled');
  assert.equal(post.caption, 'A caption from Instagram #fromig');
  assert.equal(s.fake.jobs.length, 1);

  const thumb = await s.app.inject({ url: `/api/posts/${s.id}/thumb?v=${post.thumbVersion}`, headers: { host: s.headers.host } });
  assert.equal(thumb.statusCode, 200);
  assert.deepEqual(thumb.rawPayload, JPEG_BYTES);
});

test('POST /api/posts/:id/enrich answers the post marked unavailable when Instagram no longer shows it', async (t) => {
  const s = await withBridge(t, () => igResponder([]));
  await s.post('/api/instagram/activity');
  const res = await s.enrich();
  assert.equal(res.statusCode, 200);
  assert.equal((res.json() as PostDetail).igStatus, 'unavailable');
  assert.equal((res.json() as PostDetail).thumbVersion, null);
});

test('POST /api/posts/:id/enrich: a hard stop answers IG_PAUSED with its reason, and nothing is asked afterwards', async (t) => {
  const s = await withBridge(t, () => (path) => igAnswer(path, 400, { message: 'checkpoint_required', status: 'fail' }));
  await s.post('/api/instagram/activity');
  const stopped = await s.enrich();
  assert.equal(stopped.statusCode, 409);
  assert.equal(stopped.json().code, 'IG_PAUSED');
  assert.match(stopped.json().error, /verify it's you/);
  assert.equal(s.instagram.status().pacer.pause?.kind, 'hard_stop');

  const paused = await s.enrich();
  assert.equal(paused.statusCode, 409);
  assert.equal(paused.json().code, 'IG_UNAVAILABLE');
  assert.equal(paused.json().reason, 'paused');
  assert.equal(s.fake.jobs.length, 1);
});

test('POST /api/posts/:id/enrich checks the post and the CSRF header before anything else', async (t) => {
  const s = await withBridge(t, () => igResponder([]));
  await s.post('/api/instagram/activity');
  assert.equal((await s.enrich(999)).statusCode, 404);
  const bad = await s.enrich('abc');
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, 'VALIDATION');
  assert.equal((await s.post(`/api/posts/${s.id}/enrich`, { host: s.headers.host })).statusCode, 403);
  assert.equal(s.fake.jobs.length, 0);
});

test('POST /api/posts/:id/enrich: a caller that goes away while its request waits its turn takes it out of the queue', async (t) => {
  const clock = createFakeClock();
  const other = 'BQfb1FMUQAC';
  const s = await withBridge(t, (cdn) => igResponder([igReel(CODE, cdn, Date.now()), igReel(other, cdn, Date.now())]), clock);
  const waiting = insertParsedPost(s.db, makeParsedPost({ shortcode: other }), { importId: null, source: 'export' });
  await s.post('/api/instagram/activity');
  assert.equal((await s.enrich()).statusCode, 200); // the first request goes at once; the next waits its 3–5 s gap

  // A browser leaving the post: the HTTP request is dropped while its Instagram request is still queued.
  const req = request({ host: '127.0.0.1', port: s.port, method: 'POST', path: `/api/posts/${waiting}/enrich`, headers: s.headers });
  req.on('error', () => {}); // the reset this test causes
  req.end();
  await until(() => s.instagram.pacer.status().interactive.queued === 1);
  req.destroy();
  await until(() => s.instagram.pacer.status().interactive.queued === 0);

  await clock.advance(10_000);
  await sleep(20);
  assert.equal(s.fake.jobs.length, 1, 'nothing more was asked of Instagram');
  assert.equal(s.instagram.status().pacer.inFlight, false);
  assert.equal((await s.app.inject({ url: `/api/posts/${waiting}`, headers: { host: s.headers.host } })).json().igStatus, 'unknown');
});
