import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMedia, markUnavailable } from '../src/instagram/enrich.ts';
import { parseMedia } from '../src/instagram/media.ts';
import type { ParsedMedia } from '../src/instagram/media.ts';
import { getPlayback, REFRESH_MARGIN_S } from '../src/instagram/playback.ts';
import type { PlaybackService } from '../src/instagram/playback.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { NotFoundError } from '../src/library/errors.ts';
import { until } from './helpers.ts';
import { igAnswer, igCarousel, igReel } from './support/igAnswers.ts';
import { lanes, live, settle } from './support/liveBridge.ts';
import { DAY, HOUR, seed } from './support/pacerHarness.ts';

// How a post plays (getPlayback): from the stream proxy with links that are fresh enough, after one refresh through
// the interactive lane when they are not, and Instagram's embed with the reason when Instagram cannot be asked. Through
// the real pacer, a fake PostShelf Bridge extension and a local fake CDN; nothing here reaches Instagram.

const CODE = 'BNtzJUdjAAB';
const INFO = `/api/v1/media/${shortcodeToPk(CODE)}/info/`;
/** A reel's video link lasts 30 h (see igReel), its pictures 100 h, so the video's decides when the post's expire. */
const VIDEO_LIFE_MS = 30 * HOUR;

type Live = Awaited<ReturnType<typeof live>>;
const svcOf = (s: Live): PlaybackService => ({
  db: s.db,
  mediaDir: s.config.mediaDir,
  refreshMedia: s.instagram.refreshMedia,
  clock: s.instagram.clock,
  status: s.instagram.status,
  events: s.instagram.events,
});
const play = (s: Live, id: number, opts?: Parameters<typeof getPlayback>[2]) => settle(s.clock, getPlayback(svcOf(s), id, opts));

/** Writes post CODE as Instagram described it `ageMs` ago, links included. */
function enrichedAgo(s: Live, ageMs: number): void {
  const at = s.clock.now() - ageMs;
  applyMedia(s.db, parseMedia(igReel(CODE, s.cdn.origin, at)) as ParsedMedia, { now: Math.floor(at / 1000) });
}
const expiresAt = (s: Live, id: number) =>
  (s.db.prepare('SELECT media_urls_expire_at AS at FROM posts WHERE id = ?').get(id) as { at: number | null }).at;

const reelItems = (id: number) => [
  { type: 'video', src: `/api/posts/${id}/stream/1`, poster: `/api/posts/${id}/poster/1`, width: 720, height: 1280 },
];

test('links that are fresh enough play from the stream proxy, and Instagram is not asked', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  enrichedAgo(s, VIDEO_LIFE_MS - HOUR); // an hour left
  assert.deepEqual(await play(s, id), { source: 'stream', items: reelItems(id) });
  assert.equal(s.fake.jobs.length, 0, 'no bridge job');
  assert.equal(s.cdn.seen.length, 0);
});

test('links about to expire are refreshed with exactly one media-info request, then play', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  enrichedAgo(s, VIDEO_LIFE_MS - (REFRESH_MARGIN_S - 60) * 1000); // 9 minutes left: inside the margin
  assert.deepEqual(await play(s, id), { source: 'stream', items: reelItems(id) });
  assert.deepEqual(s.fake.jobs, [INFO]);
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);
  assert.ok((expiresAt(s, id) as number) - s.clock.now() / 1000 > REFRESH_MARGIN_S, 'the new links are fresh');
});

test('a post Instagram was never asked about is asked once, then plays; preferFeedPage uses its saved-feed page', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)], pages: { 'cursor-2': [igReel(CODE, cdn, now)] } }));
  const id = s.add(CODE);
  assert.deepEqual(await play(s, id), { source: 'stream', items: reelItems(id) });
  assert.deepEqual(s.fake.jobs, [INFO]);

  s.db.prepare("UPDATE posts SET media_urls_expire_at = 1, feed_cursor = 'cursor-2' WHERE id = ?").run(id);
  assert.deepEqual(await play(s, id, { preferFeedPage: true }), { source: 'stream', items: reelItems(id) });
  assert.deepEqual(s.fake.jobs, [INFO, '/api/v1/feed/saved/posts/?count=50&max_id=cursor-2']);
});

test('a carousel plays slide by slide in its order, with a poster for each video', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igCarousel(CODE, cdn, now, ['image', 'video', 'image'])] }));
  const id = s.add(CODE);
  assert.deepEqual(await play(s, id), {
    source: 'stream',
    items: [
      { type: 'image', src: `/api/posts/${id}/stream/1`, poster: null, width: 1080, height: 1350 },
      { type: 'video', src: `/api/posts/${id}/stream/2`, poster: `/api/posts/${id}/poster/2`, width: 720, height: 900 },
      { type: 'image', src: `/api/posts/${id}/stream/3`, poster: null, width: 1080, height: 1350 },
    ],
  });
});

test('while the user is away the lane is closed: the embed, waiting on Instagram', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }), { active: false });
  const id = s.add(CODE);
  enrichedAgo(s, VIDEO_LIFE_MS); // expired
  assert.deepEqual(await play(s, id), { source: 'embed', reason: 'idle', message: '', retryAt: null });
  assert.equal(s.fake.jobs.length, 0);
});

test('paused by the user: the embed, with the pause in words', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  s.instagram.pacer.pause();
  assert.deepEqual(await play(s, id), { source: 'embed', reason: 'paused', message: 'Paused by you.', retryAt: null });
  assert.equal(s.fake.jobs.length, 0);
});

test('a hard stop while refreshing: the embed, paused, with the reason the banner shows', async (t) => {
  const s = await live(t, () => ({}), { respond: (path) => igAnswer(path, 400, { message: 'checkpoint_required', status: 'fail' }) });
  const id = s.add(CODE);
  const playback = await play(s, id);
  assert.equal(playback.source, 'embed');
  assert.ok(playback.source === 'embed');
  assert.equal(playback.reason, 'paused');
  assert.equal(playback.message, s.instagram.status().pacer.pause?.reason);
  assert.match(playback.message, /verify it's you/);
  assert.equal(s.fake.jobs.length, 1);

  assert.deepEqual(await play(s, id), { ...playback }, 'and the same words once paused, without asking again');
  assert.equal(s.fake.jobs.length, 1);
});

test("the day's interactive budget used up: the embed, with when it resets", async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  const oldest = s.clock.now() - HOUR;
  seed(s.db, 600, (i) => oldest + i, { lane: 'interactive', kind: 'media_info' });
  assert.deepEqual(await play(s, id), { source: 'embed', reason: 'budget', message: '', retryAt: oldest + DAY });
  assert.equal(s.fake.jobs.length, 0);
});

test('Instagram asking to slow down: the embed, with when it is asked again', async (t) => {
  const s = await live(t, () => ({}), { respond: (path) => igAnswer(path, 429, '') });
  const id = s.add(CODE);
  const playback = await play(s, id);
  assert.ok(playback.source === 'embed' && playback.reason === 'rate_limited', JSON.stringify(playback));
  assert.equal(playback.message, '');
  assert.equal(playback.retryAt, s.instagram.status().pacer.backoffUntil);
  assert.ok((playback.retryAt as number) > s.clock.now());
});

test('Instagram not answering properly: the embed, with what went wrong', async (t) => {
  const s = await live(t, () => ({}), { respond: (path) => igAnswer(path, 500, { status: 'fail' }) });
  const id = s.add(CODE);
  assert.deepEqual(await play(s, id), {
    source: 'embed',
    reason: 'error',
    message: 'Instagram did not answer the request. Try again in a minute.',
    retryAt: null,
  });
});

test('PostShelf Bridge not connected: the embed, saying so', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  await s.fake.close();
  await until(() => !s.instagram.status().bridge.connected);
  assert.deepEqual(await play(s, id), { source: 'embed', reason: 'not_connected', message: '', retryAt: null });
});

test('a post Instagram no longer shows is unavailable, checked before its links, and once Instagram says so', async (t) => {
  const s = await live(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const id = s.add(CODE);
  enrichedAgo(s, 0);
  markUnavailable(s.db, id); // it keeps its (fresh) links
  const unavailable = { source: 'unavailable', message: 'Not available on Instagram' };
  assert.deepEqual(await play(s, id), unavailable);
  assert.equal(s.fake.jobs.length, 0);

  const gone = s.add('BQfb1FMUQAC'); // never enriched, and the responder does not know it: Instagram answers 404
  assert.deepEqual(await play(s, gone), unavailable);
  assert.equal(s.fake.jobs.length, 1);
});

test('an unknown post is NotFoundError', async (t) => {
  const s = await live(t, () => ({}));
  await assert.rejects(getPlayback(svcOf(s), 999), NotFoundError);
  assert.equal(s.fake.jobs.length, 0);
});
