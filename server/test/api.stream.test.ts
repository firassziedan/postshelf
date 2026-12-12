import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Playback } from '../../shared/instagram.ts';
import { applyMedia, markUnavailable } from '../src/instagram/enrich.ts';
import { parseMedia } from '../src/instagram/media.ts';
import type { ParsedMedia } from '../src/instagram/media.ts';
import { openMediaStream } from '../src/instagram/playback.ts';
import { until } from './helpers.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { FAKE_USER_AGENT } from './support/fakeExtension.ts';
import { igReel } from './support/igAnswers.ts';
import { lanes, live, settle } from './support/liveBridge.ts';
import { HOUR } from './support/pacerHarness.ts';

// The stream proxy (GET /api/posts/:id/stream/:n and /poster/:n) against a local fake CDN, and the playback route.
// Nothing here reaches Instagram or its CDN.

const CODE = 'BNtzJUdjAAB';
const VIDEO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
const isVideo = (url: string) => url.startsWith(`/v/${CODE}.mp4`);

/** Answers VIDEO whole, or the one range asked for, as a CDN does. */
function sendVideo(req: IncomingMessage, res: ServerResponse): void {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  if (range === null) {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length, 'accept-ranges': 'bytes' });
    return void res.end(VIDEO);
  }
  const start = Number(range[1]);
  const end = range[2] === '' ? VIDEO.length - 1 : Math.min(Number(range[2]), VIDEO.length - 1);
  if (start > end) {
    res.writeHead(416, { 'content-type': 'text/plain', 'content-range': `bytes */${VIDEO.length}`, 'content-length': 13 });
    return void res.end('Out of range.');
  }
  res.writeHead(206, {
    'content-type': 'video/mp4',
    'content-length': end - start + 1,
    'content-range': `bytes ${start}-${end}/${VIDEO.length}`,
    'accept-ranges': 'bytes',
  });
  res.end(VIDEO.subarray(start, end + 1));
}

type VideoAnswer = (req: IncomingMessage, res: ServerResponse, call: number) => void;

/**
 * The app with post CODE enriched an hour ago (its links good for 29 more hours), a fake extension that answers its
 * media info, and a fake CDN whose answer for the video is `answerVideo` (the `call`-th video request, from 1).
 */
async function streaming(t: TestContext, answerVideo: VideoAnswer = sendVideo) {
  let calls = 0;
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }), {
    cdn: (url, res, req) => {
      if (!isVideo(url)) return false;
      answerVideo(req, res, ++calls);
      return true;
    },
  });
  const id = s.add(CODE);
  const hourAgo = s.clock.now() - HOUR;
  applyMedia(s.db, parseMedia(igReel(CODE, s.cdn.origin, hourAgo)) as ParsedMedia, { now: Math.floor(hourAgo / 1000) });
  const host = `127.0.0.1:${s.port}`;
  const get = (url: string, headers: Record<string, string> = {}) =>
    settle(s.clock, s.app.inject({ url, headers: { host, ...headers } }));
  const deps = {
    db: s.db,
    refreshMedia: s.instagram.refreshMedia,
    clock: s.instagram.clock,
    userAgent: () => s.instagram.hub.state().userAgent,
    testOrigin: s.config.testCdnOrigin,
  };
  return { ...s, id, host, get, deps, videoRequests: () => s.cdn.seen.filter((r) => isVideo(r.url)) };
}

const refuse = (status: number) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'text/plain' });
  res.end('URL signature expired');
};

test('a Range request is passed on, and answered 206 with the range, its headers and no caching', async (t) => {
  const s = await streaming(t);
  const res = await s.get(`/api/posts/${s.id}/stream/1`, { range: 'bytes=0-99' });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], 'bytes 0-99/1000');
  assert.equal(res.headers['content-length'], '100');
  assert.equal(res.headers['content-type'], 'video/mp4');
  assert.equal(res.headers['accept-ranges'], 'bytes');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(res.rawPayload, VIDEO.subarray(0, 100));

  const [seen] = s.videoRequests();
  assert.equal(seen.headers.range, 'bytes=0-99');
  assert.equal(seen.headers['user-agent'], FAKE_USER_AGENT);
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.headers.referer, undefined);

  const whole = await s.get(`/api/posts/${s.id}/stream/1`);
  assert.equal(whole.statusCode, 200);
  assert.deepEqual(whole.rawPayload, VIDEO);

  const past = await s.get(`/api/posts/${s.id}/stream/1`, { range: 'bytes=5000-' });
  assert.equal(past.statusCode, 416, 'a range past the end is the CDN’s 416');
  assert.equal(past.headers['content-range'], 'bytes */1000');
  assert.equal(past.rawPayload.length, 0);
  assert.equal(s.fake.jobs.length, 0, 'fresh links ask Instagram nothing');
});

test('the poster of a video is the picture of its slide', async (t) => {
  const s = await streaming(t);
  const res = await s.get(`/api/posts/${s.id}/poster/1`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.deepEqual(res.rawPayload, JPEG_BYTES);
  assert.match(s.cdn.seen[0].url, new RegExp(`^/v/${CODE}/1080\\.jpg\\?oe=`), 'the largest picture');
  assert.equal(s.videoRequests().length, 0);
});

test('a link the CDN refuses once is refreshed once through the interactive lane, then served', async (t) => {
  const s = await streaming(t, (req, res, call) => (call === 1 ? refuse(403)(req, res) : sendVideo(req, res)));
  const res = await s.get(`/api/posts/${s.id}/stream/1`);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.rawPayload, VIDEO);
  assert.equal(s.fake.jobs.length, 1, 'one refresh');
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);
  assert.equal(s.videoRequests().length, 2);
});

test('a link the CDN still refuses after the refresh is a 502, with no second refresh', async (t) => {
  for (const status of [403, 404, 410]) {
    await t.test(`HTTP ${status}`, async (t) => {
      const s = await streaming(t, refuse(status));
      const res = await s.get(`/api/posts/${s.id}/stream/1`);
      assert.equal(res.statusCode, 502);
      assert.equal(res.json().code, 'UPSTREAM');
      assert.match(res.json().error, /\S/);
      assert.equal(s.fake.jobs.length, 1, 'one refresh, never a loop');
      assert.equal(s.videoRequests().length, 2, 'one retry');
    });
  }
});

test('a post refreshed under a minute ago is not refreshed again when the CDN refuses its link', async (t) => {
  const s = await streaming(t, refuse(403));
  applyMedia(s.db, parseMedia(igReel(CODE, s.cdn.origin, s.clock.now())) as ParsedMedia, { now: Math.floor(s.clock.now() / 1000) });
  const res = await s.get(`/api/posts/${s.id}/stream/1`);
  assert.equal(res.statusCode, 502);
  assert.equal(s.fake.jobs.length, 0);
  assert.equal(s.videoRequests().length, 1);
});

test('a link that does not point to the CDN is a 502, and nothing is fetched', async (t) => {
  const s = await streaming(t);
  const items = [{ type: 'video', width: 720, height: 1280, imageUrl: 'https://evil.example/p.jpg', videoUrl: 'https://evil.example/v.mp4', durationS: 1 }];
  s.db.prepare('UPDATE posts SET media_json = ? WHERE id = ?').run(JSON.stringify(items), s.id);
  for (const path of ['stream', 'poster']) {
    const res = await s.get(`/api/posts/${s.id}/${path}/1`);
    assert.equal(res.statusCode, 502, path);
    assert.equal(res.json().code, 'UPSTREAM');
  }
  assert.equal(s.cdn.seen.length, 0, 'the fake CDN saw no request');
  assert.equal(s.fake.jobs.length, 0);
});

test('a post Instagram no longer shows is a 404 from the stream and the poster, its kept links never asked (P49)', async (t) => {
  const s = await streaming(t, refuse(403));
  markUnavailable(s.db, s.id); // it keeps its links, an hour old and good for 29 more hours
  for (const path of ['stream', 'poster']) {
    const res = await s.get(`/api/posts/${s.id}/${path}/1`);
    assert.equal(res.statusCode, 404, path);
    assert.equal(res.json().code, 'NOT_FOUND');
  }
  assert.equal(s.cdn.seen.length, 0, 'no CDN request');
  assert.equal(s.fake.jobs.length, 0, 'no bridge job');
});

test('only raster pictures and MP4 video are relayed (P50)', async (t) => {
  let type = 'image/svg+xml';
  const s = await streaming(t, (_req, res) => {
    res.writeHead(200, { 'content-type': type, 'content-length': VIDEO.length });
    res.end(VIDEO);
  });
  const relayed = async () => (await s.get(`/api/posts/${s.id}/stream/1`)).statusCode;
  for (const refused of ['image/svg+xml', 'image/svg+xml; charset=utf-8', 'video/webm', 'application/octet-stream', 'image/x-icon', ''])
    assert.equal(((type = refused), await relayed()), 502, refused || '(none)');
  for (const allowed of ['video/mp4', 'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'IMAGE/PNG', 'video/mp4; codecs="avc1"'])
    assert.equal(((type = allowed), await relayed()), 200, allowed);
});

test('an answer that is not a picture or a video is not served from the app', async (t) => {
  const s = await streaming(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<script>alert(1)</script>');
  });
  const res = await s.get(`/api/posts/${s.id}/stream/1`);
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().code, 'UPSTREAM');
});

test('a slide the post does not have, or a post with no links yet, is a 404; a malformed number a 400', async (t) => {
  const s = await streaming(t);
  assert.equal((await s.get(`/api/posts/${s.id}/stream/2`)).statusCode, 404);
  assert.equal((await s.get('/api/posts/999/stream/1')).statusCode, 404);
  assert.equal((await s.get(`/api/posts/${s.id}/stream/0`)).statusCode, 400);
  assert.equal((await s.get(`/api/posts/${s.id}/poster/x`)).statusCode, 400);
  const bare = s.add('BQfb1FMUQAC');
  assert.equal((await s.get(`/api/posts/${bare}/stream/1`)).statusCode, 404);
  const head = await settle(s.clock, s.app.inject({ method: 'HEAD', url: `/api/posts/${s.id}/stream/1`, headers: { host: s.host } }));
  assert.equal(head.statusCode, 404, 'no HEAD: it would read the whole video from the CDN');
  assert.equal(s.cdn.seen.length, 0);
});

test('a client that goes away aborts the request to the CDN', async (t) => {
  let cdnClosed = false;
  const s = await streaming(t, (_req, res) => {
    res.once('close', () => (cdnClosed = true));
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length });
    res.write(VIDEO.subarray(0, 100)); // and the rest never
  });
  const req = request({ host: '127.0.0.1', port: s.port, path: `/api/posts/${s.id}/stream/1`, headers: { host: s.host } });
  req.on('error', () => {}); // the reset this test causes
  const firstBytes = new Promise<void>((resolve) => req.on('response', (res) => res.once('data', () => resolve())));
  req.end();
  await firstBytes;
  assert.equal(cdnClosed, false);
  req.destroy();
  await until(() => cdnClosed);
});

test('a CDN that stops sending is given up after the idle time; a slow one that keeps sending is not', async (t) => {
  let stalledClosed = false;
  const s = await streaming(t, (_req, res, call) => {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length });
    if (call === 1) {
      res.once('close', () => (stalledClosed = true));
      return void res.write(VIDEO.subarray(0, 100)); // and the rest never
    }
    void (async () => {
      for (let i = 0; i < 10; i++) {
        res.write(VIDEO.subarray(i * 100, (i + 1) * 100));
        await sleep(30);
      }
      res.end();
    })();
  });
  const open = () => openMediaStream(s.deps, s.id, 1, 'media', { signal: new AbortController().signal, idleMs: 100 });
  const read = async (body: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    return Buffer.concat(chunks);
  };

  const stalled = await open();
  assert.equal(stalled.status, 200);
  await assert.rejects(read(stalled.body!));
  await until(() => stalledClosed);

  const slow = await open(); // 300 ms in all, never 100 ms without bytes
  assert.deepEqual(await read(slow.body!), VIDEO);
});

test('GET /api/posts/:id/playback answers how to play the post; feed=1 prefers its saved-feed page', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)], pages: { 'cursor-9': [igReel(CODE, cdn, now)] } }));
  const id = s.add(CODE);
  s.db.prepare("UPDATE posts SET feed_cursor = 'cursor-9' WHERE id = ?").run(id);
  const get = (url: string) => settle(s.clock, s.app.inject({ url, headers: { host: `127.0.0.1:${s.port}` } }));

  const res = await get(`/api/posts/${id}/playback?feed=1`);
  assert.equal(res.statusCode, 200);
  const playback = res.json() as Playback;
  assert.equal(playback.source, 'stream');
  assert.deepEqual(s.fake.jobs, ['/api/v1/feed/saved/posts/?count=50&max_id=cursor-9']);

  s.db.prepare('UPDATE posts SET media_urls_expire_at = 1 WHERE id = ?').run(id);
  assert.equal((await get(`/api/posts/${id}/playback`)).json().source, 'stream');
  assert.equal(s.fake.jobs.length, 2);
  assert.match(s.fake.jobs[1], /^\/api\/v1\/media\/\d+\/info\/$/, 'without feed=1, the post alone');

  assert.equal((await get('/api/posts/999/playback')).statusCode, 404);
  assert.equal((await get('/api/posts/abc/playback')).statusCode, 400);
});
