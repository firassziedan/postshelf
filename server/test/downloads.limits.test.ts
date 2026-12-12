import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { buildTestApp, tempDir, until } from './helpers.ts';
import { downloadApp, enrich, freeSpace, GIB } from './support/downloadHarness.ts';
import { igReel } from './support/igAnswers.ts';
import { HOUR, MIN, seed } from './support/pacerHarness.ts';

// The download queue against Instagram's background limit (P53) and the disk it writes to: posts that need fresh links
// wait without holding a slot while the background budget is used up, and the free space is read as the server starts.
// Through the whole app with a fake PostShelf Bridge extension and a local fake CDN; nothing here reaches Instagram.

const CODES = ['BNtzJUdjAAB', 'BQfb1FMUQAC', 'CZxBFLr1QAD', 'Db0vwTejAAE'];

type App = Awaited<ReturnType<typeof downloadApp>>;
/**
 * Lets fake time pass to `target` in steps that PostShelf Bridge's pings keep up with: the fake extension answers them in real
 * time, and the bridge drops an extension after a minute of silence.
 */
async function passTime(s: App, target: number): Promise<void> {
  while (s.clock.now() < target) {
    await s.clock.advance(Math.min(15_000, target - s.clock.now()));
    await sleep(5);
  }
}

/** The media-info requests sent to Instagram (seeded rows are saved-feed pages), by lane, oldest first. */
const mediaLanes = (s: App) =>
  (s.db.prepare("SELECT lane FROM ig_requests WHERE kind = 'media_info' ORDER BY id").all() as { lane: string }[]).map((r) => r.lane);

test('with the background limit used up, bulk posts that need fresh links wait without a slot; fresh ones and a single Download still run', async (t) => {
  const s = await downloadApp(t, (cdn, now) => ({ medias: CODES.map((code) => igReel(code, cdn, now)) }));
  const oldest = s.clock.now() - 30 * MIN;
  seed(s.db, 300, (i) => oldest + i); // the hour's 300 background requests are used up
  const [stale1, stale2, fresh, single] = CODES.map((code) => s.addPost(code));
  const longAgo = s.clock.now() - 40 * HOUR; // the reels' video links last 30 h
  for (const code of [CODES[0], CODES[1], CODES[3]]) enrich(s.db, igReel(code, s.cdn.origin, longAgo), longAgo);
  enrich(s.db, igReel(CODES[2], s.cdn.origin, s.clock.now()), s.clock.now());

  await s.enqueue(stale1, stale2, fresh);
  await s.waitFor(() => s.state(fresh) === 'done', 'the post with fresh links');
  const waiting = s.downloads.status();
  assert.deepEqual(
    { blocked: waiting.blocked, retryAt: waiting.retryAt, queued: waiting.queued, current: waiting.current },
    { blocked: 'budget', retryAt: oldest + HOUR, queued: 2, current: [] },
  );
  assert.deepEqual(
    s.cards.filter((c) => c.id === stale1 || c.id === stale2),
    [],
    'they never started, so they never held a slot',
  );
  assert.equal(s.fake.jobs.length, 0);

  await s.enqueue(single); // a Download click refreshes in the interactive lane, which has its own budget
  await s.waitFor(() => s.state(single) === 'done', 'the single download');
  assert.deepEqual(mediaLanes(s), ['interactive']);
  assert.equal(s.state(stale1), 'queued');

  // Once the hour's limit frees up, the bulk posts go on by themselves (the queue looks a second after the reset).
  await passTime(s, oldest + HOUR + 1500);
  await s.waitFor(() => s.state(stale1) === 'done' && s.state(stale2) === 'done', 'the bulk downloads after the limit');
  assert.deepEqual(mediaLanes(s), ['interactive', 'background', 'background']);
  assert.equal(s.downloads.status().blocked, null);
  assert.equal(s.downloads.status().retryAt, null);
});

test('a bulk refresh still waiting its turn when the limit runs out gives its slot back, and a single Download gets it', async (t) => {
  const s = await downloadApp(t, (cdn, now) => ({ medias: CODES.map((code) => igReel(code, cdn, now)) }));
  const oldest = s.clock.now() - 30 * MIN;
  seed(s.db, 299, (i) => oldest + i); // one background request left this hour
  const [first, second, single] = CODES.slice(0, 3).map((code) => s.addPost(code));
  const longAgo = s.clock.now() - 40 * HOUR;
  for (const code of CODES.slice(0, 3)) enrich(s.db, igReel(code, s.cdn.origin, longAgo), longAgo);

  await s.enqueue(first, second);
  await s.waitFor(
    () => s.state(first) === 'done' && s.state(second) === 'queued' && s.downloads.status().blocked === 'budget',
    'the first download, and the second back in the queue',
  );
  assert.deepEqual(s.downloads.status().current, [], 'no slot is held');
  assert.equal(s.downloads.status().retryAt, oldest + HOUR);
  assert.deepEqual(mediaLanes(s), ['background'], 'the second refresh was never sent');

  await s.enqueue(single);
  await s.waitFor(() => s.state(single) === 'done', 'the single download');
  assert.deepEqual(mediaLanes(s), ['background', 'interactive']);
  assert.equal(s.state(second), 'queued');
});

test("a server start reads the free space at once, from the media folder's parent while it is not there yet, and makes no media folder", async (t) => {
  const asked: string[] = [];
  const statfs = async (path: string) => {
    asked.push(path);
    return freeSpace(20 * GIB);
  };
  const { app, config, downloads } = await buildTestApp({ downloads: { statfs, start: true } });
  t.after(() => app.close());
  await until(() => downloads.status().freeBytes !== null);
  assert.equal(downloads.status().freeBytes, 20 * GIB);
  assert.equal(downloads.status().blocked, null);
  assert.equal(asked[0], config.dataDir, 'media/ does not exist yet: its parent is read');
  const res = await app.inject({ url: '/api/downloads', headers: { host: '127.0.0.1:4317' } });
  assert.equal(res.json().freeBytes, 20 * GIB);
  assert.equal(existsSync(config.mediaDir), false, 'reading the free space never makes the media folder');
});

/** Queues a post that needs fresh links and one whose links are fresh, then lets two minutes of fake time pass. */
async function queueWhileUnreachable(s: App) {
  const [stale, fresh] = CODES.slice(0, 2).map((code) => s.addPost(code));
  const longAgo = s.clock.now() - 40 * HOUR;
  enrich(s.db, igReel(CODES[0], s.cdn.origin, longAgo), longAgo);
  enrich(s.db, igReel(CODES[1], s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(stale, fresh);
  await passTime(s, s.clock.now() + 2 * MIN);
  await sleep(20);
  const status = s.downloads.status();
  assert.deepEqual(
    { blocked: status.blocked, freeBytes: status.freeBytes, queued: status.queued, current: status.current },
    { blocked: 'disk_low', freeBytes: null, queued: 2, current: [] },
  );
  assert.deepEqual([s.state(stale), s.state(fresh)], ['queued', 'queued']);
  assert.deepEqual(s.cards, [], 'no job started');
  assert.equal(s.fake.jobs.length, 0, 'no refresh was spent on posts that cannot be written');
  assert.equal(s.cdn.seen.length, 0);
  return [stale, fresh];
}

test('with the media disk unplugged (its folder and the folder above it gone), the queue holds: nothing starts or fails', async (t) => {
  const mediaDir = join(tempDir(), 'Ext', 'media'); // as /Volumes/Ext/media with the disk away
  const s = await downloadApp(t, (cdn, now) => ({ medias: CODES.map((code) => igReel(code, cdn, now)) }), { mediaDir });
  const ids = await queueWhileUnreachable(s);
  assert.equal(existsSync(dirname(mediaDir)), false, 'nothing is made in its place');

  mkdirSync(dirname(mediaDir)); // plugged in again: the queue goes on at its next look
  await s.waitFor(() => ids.every((id) => s.state(id) === 'done'), 'the downloads once the disk is back');
  assert.equal(s.downloads.status().blocked, null);
});

test('a media folder that is a dangling symlink holds the queue the same, and nothing is made where it points', async (t) => {
  const root = tempDir();
  const target = join(root, 'gone');
  const mediaDir = join(root, 'media');
  symlinkSync(target, mediaDir);
  const s = await downloadApp(t, (cdn, now) => ({ medias: CODES.map((code) => igReel(code, cdn, now)) }), { mediaDir });
  await queueWhileUnreachable(s);
  assert.equal(existsSync(target), false);
});

test('a single Download put back while Instagram was paused runs as soon as the pause ends, even with the background limit used up', async (t) => {
  const s = await downloadApp(t, (cdn, now) => ({ medias: CODES.map((code) => igReel(code, cdn, now)) }));
  const [warm, single] = CODES.slice(0, 2).map((code) => s.addPost(code));
  const longAgo = s.clock.now() - 40 * HOUR;
  for (const code of CODES.slice(0, 2)) enrich(s.db, igReel(code, s.cdn.origin, longAgo), longAgo);
  await s.enqueue(warm); // a first request, so the next one waits for its gap in the pacer
  await s.waitFor(() => s.state(warm) === 'done', 'the first download');

  await s.enqueue(single);
  await until(() => s.instagram.status().pacer.interactive.queued === 1); // its refresh waits its turn…
  s.instagram.pacer.pause(); // …and the pause sends it back to the queue
  await until(() => s.state(single) === 'queued' && s.downloads.status().blocked === 'paused');

  seed(s.db, 300, (i) => s.clock.now() - 30 * MIN + i); // meanwhile the background limit is used up
  s.instagram.pacer.noteActivity();
  s.instagram.pacer.resume();
  await s.waitFor(() => s.state(single) === 'done', 'the single download after Resume');
  assert.deepEqual(mediaLanes(s), ['interactive', 'interactive']);
});
