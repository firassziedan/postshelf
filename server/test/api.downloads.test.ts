import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import type { PlaybackItem } from '../../shared/instagram.ts';
import type { PostDetail } from '../../shared/types.ts';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { MEDIA_UNREADABLE_MESSAGE, MISSING_FILES_MESSAGE } from '../src/downloads/files.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { markUnavailable } from '../src/instagram/enrich.ts';
import { getPlayback } from '../src/instagram/playback.ts';
import type { PlaybackService } from '../src/instagram/playback.ts';
import { buildTestApp, lockLibrary, makeParsedPost } from './helpers.ts';
import { downloadApp, enrich, freeSpace, GB, GIB, VIDEO_BYTES } from './support/downloadHarness.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { igCarousel, igReel } from './support/igAnswers.ts';
import { settle } from './support/liveBridge.ts';

// The download routes, the file route that plays a download from disk, and playback preferring the files. Through the
// whole app with a fake PostShelf Bridge extension and a local fake CDN; nothing here reaches Instagram or its CDN.

const CODE = 'BNtzJUdjAAB';
const OTHER = 'BQfb1FMUQAC';
const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

test('POST /api/downloads queues the selection and says how many; GET /api/downloads says where the queue stands', async (t) => {
  const { app, db } = await buildTestApp({ downloads: { statfs: async () => freeSpace(8 * GIB) } }); // not started
  t.after(() => app.close());
  const add = (code: string) => insertParsedPost(db, makeParsedPost({ shortcode: code }), { importId: null, source: 'export' });
  const [a, b] = [add(CODE), add(OTHER)];
  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/downloads', headers: WRITE, payload: payload as object });

  const one = await post({ selector: { ids: [a] } });
  assert.equal(one.statusCode, 200);
  assert.deepEqual(one.json(), { queued: 1, skipped: 0 });
  const lane = (id: number) => (db.prepare('SELECT download_lane AS lane FROM posts WHERE id = ?').get(id) as { lane: string }).lane;
  assert.equal(lane(a), 'interactive');
  const all = await post({ selector: { query: { view: 'all' }, excludeIds: [] } });
  assert.deepEqual(all.json(), { queued: 1, skipped: 1 }, 'a query takes the defaults for what it leaves out');
  assert.equal(lane(b), 'background');
  for (const bad of [{}, { selector: { ids: ['1'] } }, { selector: { query: { view: 'nope' }, excludeIds: [] } }, { selector: { ids: [a] }, x: 1 }])
    assert.equal((await post(bad)).statusCode, 400, JSON.stringify(bad));

  const status = await app.inject({ url: '/api/downloads', headers: HOST });
  assert.equal(status.statusCode, 200);
  assert.deepEqual(status.json(), {
    queued: 2,
    downloading: 0,
    done: 0,
    failed: 0,
    doneBytes: 0,
    freeBytes: 8 * GIB,
    minFreeBytes: 5 * GB,
    blocked: null,
    retryAt: null,
    current: [],
  });
});

test('PUT /api/settings/downloads sets the free-space guard, a whole number of GB from 1 to 500', async (t) => {
  const { app, config } = await buildTestApp({ downloads: { statfs: async () => freeSpace(4 * GIB) } });
  t.after(() => app.close());
  const settings = () => app.inject({ url: '/api/settings/downloads', headers: HOST }).then((res) => res.json());
  assert.deepEqual(await settings(), { folder: config.mediaDir, minFreeGb: 5 });
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/settings/downloads', headers: WRITE, payload: payload as object });
  const low = (await app.inject({ url: '/api/downloads', headers: HOST })).json();
  assert.equal(low.blocked, 'disk_low', '4 GB free is below the 5 GB default');

  const set = await put({ minFreeGb: 3 });
  assert.equal(set.statusCode, 200);
  assert.equal(set.json().minFreeBytes, 3 * GB);
  assert.equal(set.json().blocked, null);
  assert.equal((await app.inject({ url: '/api/downloads', headers: HOST })).json().minFreeBytes, 3 * GB, 'it is kept');
  assert.deepEqual(await settings(), { folder: config.mediaDir, minFreeGb: 3 });
  for (const bad of [{ minFreeGb: 0 }, { minFreeGb: 501 }, { minFreeGb: 2.5 }, { minFreeGb: '5' }, {}, { minFreeGb: 5, x: 1 }])
    assert.equal((await put(bad)).statusCode, 400, JSON.stringify(bad));
  assert.equal((await put({ minFreeGb: 500 })).json().blocked, 'disk_low');
});

test('the free-space guard counts a GB as 1,000,000,000 bytes, as Settings and the README write it', async (t) => {
  const { app } = await buildTestApp({ downloads: { statfs: async () => freeSpace(5.2 * GB) } }); // more than 5 GB, less than 5 GiB
  t.after(() => app.close());
  const status = (await app.inject({ url: '/api/downloads', headers: HOST })).json();
  assert.equal(status.minFreeBytes, 5 * GB);
  assert.equal(status.blocked, null, '5.2 GB free is above the 5 GB default');
});

/** A post downloaded by hand into `<mediaDir>/ig_owner/CODE/`: a video, a picture and post.json. */
async function downloadedByHand() {
  const ctx = await buildTestApp();
  const id = insertParsedPost(ctx.db, makeParsedPost({ shortcode: CODE }), { importId: null, source: 'export' });
  const dir = join(ctx.config.mediaDir, 'ig_owner', CODE);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '01.mp4'), VIDEO_BYTES);
  writeFileSync(join(dir, '02.jpg'), JPEG_BYTES);
  writeFileSync(join(dir, 'post.json'), JSON.stringify({ files: ['01.mp4', '02.jpg'] }));
  ctx.db.prepare("UPDATE posts SET download_state = 'done', download_dir = ?, download_bytes = 1 WHERE id = ?").run(`ig_owner/${CODE}`, id);
  return { ...ctx, id, dir };
}

test('GET /api/posts/:id/file/:n serves a downloaded file from disk with ranges, whatever Instagram says, and 404 without one', async (t) => {
  const { app, db, id } = await downloadedByHand();
  t.after(() => app.close());
  markUnavailable(db, id); // Instagram no longer shows it: the download still plays
  const get = (url: string, range?: string) => app.inject({ url, headers: { ...HOST, ...(range !== undefined && { range }) } });

  const whole = await get(`/api/posts/${id}/file/1`);
  assert.equal(whole.statusCode, 200);
  assert.equal(whole.headers['content-type'], 'video/mp4');
  assert.equal(whole.headers['content-length'], String(VIDEO_BYTES.length));
  assert.equal(whole.headers['accept-ranges'], 'bytes');
  assert.equal(whole.headers['cache-control'], 'no-store', 'the browser keeps no copy of a downloaded file');
  assert.deepEqual(whole.rawPayload, VIDEO_BYTES);

  const part = await get(`/api/posts/${id}/file/1`, 'bytes=0-99');
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers['content-range'], `bytes 0-99/${VIDEO_BYTES.length}`);
  assert.equal(part.headers['content-length'], '100');
  assert.equal(part.headers['cache-control'], 'no-store', 'nor of a part of one');
  assert.deepEqual(part.rawPayload, VIDEO_BYTES.subarray(0, 100));
  const tail = await get(`/api/posts/${id}/file/1`, 'bytes=3990-');
  assert.equal(tail.statusCode, 206);
  assert.deepEqual(tail.rawPayload, VIDEO_BYTES.subarray(3990));
  const suffix = await get(`/api/posts/${id}/file/1`, 'bytes=-10');
  assert.equal(suffix.headers['content-range'], `bytes 3990-3999/${VIDEO_BYTES.length}`);
  const beyond = await get(`/api/posts/${id}/file/1`, 'bytes=5000-');
  assert.equal(beyond.statusCode, 416);
  assert.equal(beyond.headers['content-range'], `bytes */${VIDEO_BYTES.length}`);
  assert.equal(beyond.headers['cache-control'], 'no-store');

  const picture = await get(`/api/posts/${id}/file/2`);
  assert.equal(picture.statusCode, 200);
  assert.equal(picture.headers['content-type'], 'image/jpeg');
  assert.deepEqual(picture.rawPayload, JPEG_BYTES);
  assert.equal((await get(`/api/posts/${id}/file/3`)).statusCode, 404);
  assert.equal((await get('/api/posts/999/file/1')).statusCode, 404);
  assert.equal((await get(`/api/posts/${id}/file/x`)).statusCode, 400);
  db.prepare("UPDATE posts SET download_state = 'queued' WHERE id = ?").run(id);
  assert.equal((await get(`/api/posts/${id}/file/1`)).statusCode, 404, 'only a finished download is served');
});

test('with the lock on, a file from disk is still sent no-store: a stored copy could be read on a locked page (A12c)', async (t) => {
  const { app, db, id } = await downloadedByHand();
  t.after(() => app.close());
  const { cookie } = await lockLibrary(db);
  const get = (range?: string) =>
    app.inject({ url: `/api/posts/${id}/file/1`, headers: { ...HOST, cookie, ...(range !== undefined && { range }) } });
  assert.equal((await app.inject({ url: `/api/posts/${id}/file/1`, headers: HOST })).statusCode, 401, 'the lock is on');

  // The route's own no-store: the lock only fills it in for an answer that says nothing about caching (A12), so a route
  // that asked for a stored copy would get one, lock or no lock.
  const whole = await get();
  assert.equal(whole.statusCode, 200);
  assert.equal(whole.headers['cache-control'], 'no-store');
  const part = await get('bytes=0-99');
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers['cache-control'], 'no-store');
  const beyond = await get('bytes=5000-');
  assert.equal(beyond.statusCode, 416);
  assert.equal(beyond.headers['cache-control'], 'no-store');
});

test('DELETE /api/posts/:id/download removes the folder and resets the post', async (t) => {
  const s = await downloadApp(t);
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'done');
  const del = () => s.app.inject({ method: 'DELETE', url: `/api/posts/${id}/download`, headers: { ...WRITE, host: `127.0.0.1:${s.port}` } });

  const res = await del();
  assert.equal(res.statusCode, 200);
  const post = res.json() as PostDetail;
  assert.deepEqual(
    { state: post.downloadState, bytes: post.downloadBytes, at: post.downloadedAt, error: post.downloadError },
    { state: 'none', bytes: null, at: null, error: null },
  );
  assert.equal(existsSync(join(s.mediaDir, 'ig_owner')), false, 'the folder, and the owner folder it emptied, are gone');
  assert.equal(s.row(id).download_dir, null);
  assert.equal(s.cards.at(-1)?.downloadState, 'none');
  assert.equal(s.downloads.status().done, 0);
  assert.equal((await del()).statusCode, 200, 'nothing left to delete is fine');
  assert.equal((await s.app.inject({ method: 'DELETE', url: '/api/posts/999/download', headers: { ...WRITE, host: `127.0.0.1:${s.port}` } })).statusCode, 404);
});

test('deleting a download under way stops it, and nothing of it is left', async (t) => {
  const s = await downloadApp(t, () => ({}), {
    cdn: (url, res) => {
      if (!url.includes('.mp4')) return false;
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO_BYTES.length });
      res.write(VIDEO_BYTES.subarray(0, 500));
      return true;
    },
  });
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await s.waitFor(() => s.files(`ig_owner/${CODE}`)?.includes('01.mp4.partial') === true, 'the download to start');
  const res = await s.app.inject({ method: 'DELETE', url: `/api/posts/${id}/download`, headers: { ...WRITE, host: `127.0.0.1:${s.port}` } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().downloadState, 'none');
  assert.equal(existsSync(join(s.mediaDir, 'ig_owner')), false);
  await s.clock.advance(5000);
  await sleep(30);
  assert.equal(s.state(id), 'none', 'the stopped job wrote nothing afterwards');
  assert.equal(existsSync(join(s.mediaDir, 'ig_owner')), false);
  assert.deepEqual(s.downloads.status().current, []);
});

test('a downloaded post plays from its files, even once Instagram no longer shows it; with its folder gone it is marked failed and streams', async (t) => {
  const s = await downloadApp(t);
  const id = s.addPost(CODE);
  enrich(s.db, igCarousel(CODE, s.cdn.origin, s.clock.now(), ['image', 'video']), s.clock.now());
  s.db.prepare('UPDATE posts SET thumb_path = ? WHERE id = ?').run(`${CODE}.jpg`, id);
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'done');
  const svc: PlaybackService = {
    db: s.db,
    mediaDir: s.config.mediaDir,
    refreshMedia: s.instagram.refreshMedia,
    clock: s.instagram.clock,
    status: s.instagram.status,
    events: s.instagram.events,
  };
  // The video's poster is the thumbnail, by the post's library id, at its current version.
  const fromDisk = (): PlaybackItem[] => [
    { type: 'image', src: `/api/posts/${id}/file/1`, poster: null, width: 1080, height: 1350 },
    { type: 'video', src: `/api/posts/${id}/file/2`, poster: `/api/posts/${id}/thumb?v=${s.row(id).enriched_at}`, width: 720, height: 900 },
  ];
  const played = await settle(s.clock, getPlayback(svc, id));
  assert.deepEqual(played, { source: 'file', items: fromDisk() });
  assert.doesNotMatch(JSON.stringify(played), new RegExp(CODE), 'no address in it names the Instagram code (A19a)');
  mkdirSync(s.config.thumbsDir, { recursive: true });
  writeFileSync(join(s.config.thumbsDir, `${CODE}.jpg`), JPEG_BYTES);
  const poster = await s.app.inject({ url: fromDisk()[1].poster ?? '', headers: { host: `127.0.0.1:${s.port}` } });
  assert.deepEqual([poster.statusCode, poster.rawPayload], [200, JPEG_BYTES], 'the poster is the saved thumbnail');
  markUnavailable(s.db, id);
  assert.deepEqual(await settle(s.clock, getPlayback(svc, id)), { source: 'file', items: fromDisk() }, 'Instagram removed it: it still plays');
  const viaRoute = await s.app.inject({ url: `/api/posts/${id}/playback`, headers: { host: `127.0.0.1:${s.port}` } });
  assert.deepEqual(viaRoute.json(), { source: 'file', items: fromDisk() });
  assert.equal(s.fake.jobs.length, 0);

  s.db.prepare("UPDATE posts SET ig_status = 'ok' WHERE id = ?").run(id);
  rmSync(join(s.mediaDir, 'ig_owner', CODE), { recursive: true });
  const streamed = await settle(s.clock, getPlayback(svc, id));
  assert.equal(streamed.source, 'stream');
  assert.equal(s.state(id), 'failed');
  assert.equal(s.row(id).download_error, MISSING_FILES_MESSAGE);
  assert.equal(MISSING_FILES_MESSAGE, 'The downloaded files are missing — download again');
  assert.equal(s.cards.at(-1)?.downloadState, 'failed');
  assert.equal(s.downloads.status().done, 0);
});

test('the bulk selector of a whole view downloads it in the background', async (t) => {
  const s = await downloadApp(t);
  const ids = [CODE, OTHER].map((code) => {
    const id = s.addPost(code);
    enrich(s.db, igReel(code, s.cdn.origin, s.clock.now()), s.clock.now());
    return id;
  });
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/downloads',
    headers: { ...WRITE, host: `127.0.0.1:${s.port}` },
    payload: { selector: { query: { ...DEFAULT_QUERY, view: 'all' }, excludeIds: [] } },
  });
  assert.deepEqual(res.json(), { queued: 2, skipped: 0 });
  await s.waitFor(() => ids.every((id) => s.state(id) === 'done'), 'both downloads');
  const counts = (await s.app.inject({ url: '/api/counts', headers: { host: `127.0.0.1:${s.port}` } })).json();
  assert.equal(counts.downloaded, 2);
  assert.equal(counts.downloadedBytes, s.downloads.status().doneBytes);
});

test("a download whose disk can't be read stays done and streams meanwhile; only files gone from a reachable media folder mark it failed", async (t) => {
  const s = await downloadApp(t);
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'done');
  const svc: PlaybackService = {
    db: s.db,
    mediaDir: s.config.mediaDir,
    refreshMedia: s.instagram.refreshMedia,
    clock: s.instagram.clock,
    status: s.instagram.status,
    events: s.instagram.events,
  };
  const play = () => settle(s.clock, getPlayback(svc, id));
  const file = () => s.app.inject({ url: `/api/posts/${id}/file/1`, headers: { host: `127.0.0.1:${s.port}` } });
  const dir = join(s.mediaDir, 'ig_owner', CODE);
  const kept = () => {
    assert.equal(s.state(id), 'done');
    assert.equal(s.row(id).download_dir, `ig_owner/${CODE}`);
  };

  // The disk with the media folder is unplugged: the folder itself is gone.
  const away = `${s.mediaDir}-away`;
  renameSync(s.mediaDir, away);
  assert.equal((await play()).source, 'stream');
  kept();
  const unplugged = await file();
  assert.equal(unplugged.statusCode, 503);
  assert.deepEqual(unplugged.json(), { error: MEDIA_UNREADABLE_MESSAGE, code: 'MEDIA_UNREADABLE' });
  renameSync(away, s.mediaDir);
  assert.equal((await play()).source, 'file', 'plugged in again, it plays from disk');

  // A folder the app may not read (EACCES): the same, and nothing is forgotten.
  chmodSync(dir, 0o000);
  try {
    assert.equal((await play()).source, 'stream');
    kept();
    assert.equal((await file()).statusCode, 503);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.equal((await play()).source, 'file');

  // A file gone from a media folder that is there: that download is missing for good.
  rmSync(join(dir, '01.mp4'));
  assert.equal((await play()).source, 'stream');
  assert.equal(s.state(id), 'failed');
  assert.equal(s.row(id).download_error, MISSING_FILES_MESSAGE);
  assert.equal((await file()).statusCode, 404);
});
