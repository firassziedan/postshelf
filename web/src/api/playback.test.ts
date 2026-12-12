import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { EmbedReason, Playback } from '../../../shared/instagram.ts';
import {
  keepAskingPlayback,
  PLAYBACK_STALE_MS,
  playbackOptions,
  playbackRefetchIn,
  playbackStaleTime,
  scheduleUnattendedRefetch,
} from './playback.ts';
import { fakeServer, flush, resetHarness } from './testHarness.ts';

afterEach(() => {
  mock.timers.reset();
  resetHarness();
});

const embed = (reason: EmbedReason, retryAt: number | null = null): Playback => ({ source: 'embed', reason, message: '', retryAt });
const stream: Playback = { source: 'stream', items: [] };

test('playbackOptions: one entry per post, never retried, asking with feed=1 only when told', () => {
  const plain = playbackOptions(7);
  assert.deepEqual(plain.queryKey, ['playback', 7]);
  assert.equal(plain.retry, false);
  assert.deepEqual(playbackOptions(7, { feed: true }).queryKey, ['playback', 7], 'feed or not, the same post');
});

test('an answer that cost Instagram a request (or says it will) is kept 5 minutes', () => {
  for (const data of [stream, { source: 'file', items: [] } as Playback, { source: 'unavailable', message: 'x' } as Playback, embed('error')])
    assert.equal(playbackStaleTime(data), PLAYBACK_STALE_MS, data.source);
  assert.equal(PLAYBACK_STALE_MS, 5 * 60_000);
});

test('an embed shown because Instagram was not asked is asked again whenever the post shows again (it costs no request)', () => {
  for (const reason of ['not_connected', 'paused', 'idle', 'budget', 'rate_limited'] as const)
    assert.equal(playbackStaleTime(embed(reason)), 0, reason);
  assert.equal(playbackStaleTime(undefined), PLAYBACK_STALE_MS);
});

test('the player asks again at the time it names, and soon while waiting on Instagram', () => {
  const now = 1_000_000;
  assert.equal(playbackRefetchIn(embed('budget', now + 90_000), now), 90_000);
  assert.equal(playbackRefetchIn(embed('rate_limited', now + 60_000), now), 60_000);
  assert.equal(playbackRefetchIn(embed('rate_limited', now - 5), now), 1000, 'a time that has passed: in a second');
  assert.equal(playbackRefetchIn(embed('idle'), now), 10_000);
  for (const data of [stream, embed('not_connected'), embed('paused'), embed('error'), embed('budget'), undefined])
    assert.equal(playbackRefetchIn(data, now), false, JSON.stringify(data));
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

test('a fetch the user started (showing the post) says the user is here first, then asks how the post plays', async () => {
  const server = fakeServer();
  const qc = client();
  const shown = qc.fetchQuery(playbackOptions(7));
  await flush();
  assert.deepEqual(server.log(), ['POST /api/instagram/activity']);
  server.waiting('POST', '/api/instagram/activity').respond(204);
  await flush();
  assert.deepEqual(server.log(), ['POST /api/instagram/activity', 'GET /api/posts/7/playback']);
  server.waiting('GET', '/api/posts/7/playback').respond(200, stream);
  assert.deepEqual(await shown, stream);

  const fed = qc.fetchQuery(playbackOptions(8, { feed: true }));
  await flush();
  server.waiting('POST', '/api/instagram/activity').respond(204);
  await flush();
  server.waiting('GET', '/api/posts/8/playback?feed=1').respond(200, stream);
  assert.deepEqual(await fed, stream);
  qc.clear();
});

test('a refetch on a timer (at the time an embed names) asks again without saying the user is here (P48)', async () => {
  const server = fakeServer();
  const qc = client();
  const now = Date.now();
  const waiting = embed('budget', now + 60_000);
  qc.setQueryData(playbackOptions(7).queryKey, waiting);

  mock.timers.enable({ apis: ['setTimeout'] });
  const cancel = scheduleUnattendedRefetch(qc, 7, waiting, {}, now);
  assert.ok(cancel !== null, 'a refetch is scheduled');
  mock.timers.tick(59_999);
  mock.timers.reset();
  await flush();
  assert.deepEqual(server.log(), [], 'not before the time');

  mock.timers.enable({ apis: ['setTimeout'] });
  const again = scheduleUnattendedRefetch(qc, 7, waiting, {}, now);
  mock.timers.tick(60_000);
  mock.timers.reset();
  await flush();
  assert.deepEqual(server.log(), ['GET /api/posts/7/playback'], 'no activity ping: nobody may be there');
  server.waiting('GET', '/api/posts/7/playback').respond(200, stream);
  await flush();
  assert.deepEqual(qc.getQueryData(playbackOptions(7).queryKey), stream);
  cancel?.();
  again?.();
  qc.clear();
});

test('nothing is scheduled for an answer that names no time, and a cancelled schedule never fires', async () => {
  const server = fakeServer();
  const qc = client();
  for (const data of [stream, embed('not_connected'), embed('paused'), embed('error'), undefined])
    assert.equal(scheduleUnattendedRefetch(qc, 7, data, {}, Date.now()), null, JSON.stringify(data));

  mock.timers.enable({ apis: ['setTimeout'] });
  const cancel = scheduleUnattendedRefetch(qc, 7, embed('idle'), {}, Date.now());
  cancel?.();
  mock.timers.tick(60_000);
  mock.timers.reset();
  await flush();
  assert.deepEqual(server.log(), []);
  qc.clear();
});

/** Lets answered requests land (promises and I/O), without moving the mocked timers. */
const settled = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('a player waiting on a closed lane keeps checking: an identical answer still plans the next poll (round 2)', async () => {
  const server = fakeServer();
  const qc = client();
  mock.timers.enable({ apis: ['setTimeout'] });
  const key = playbackOptions(7).queryKey;
  qc.setQueryData(key, embed('idle'));
  // What the player shows: an observer of the entry. An identical answer keeps the very same data for it.
  const observer = new QueryObserver(qc, { ...playbackOptions(7), enabled: false });
  const unsubscribe = observer.subscribe(() => {});
  const shown = observer.getCurrentResult().data;
  const stop = keepAskingPlayback(qc, 7, {}); // what usePlayback runs while the post is shown

  const polls = () => server.log().filter((r) => r === 'GET /api/posts/7/playback').length;
  const poll = async (answer: (r: { respond: (status: number, body?: unknown) => void }) => void) => {
    mock.timers.tick(10_000);
    await settled();
    answer(server.waiting('GET', '/api/posts/7/playback'));
    await settled();
  };

  await poll((r) => r.respond(200, embed('idle')));
  assert.equal(polls(), 1);
  assert.equal(observer.getCurrentResult().data, shown, 'the same idle answer: the data reference does not change');
  await poll((r) => r.respond(200, embed('idle')));
  assert.equal(polls(), 2, 'a second poll after an identical answer');
  await poll((r) => r.respond(500, { error: 'Server down for a moment', code: 'INTERNAL' }));
  assert.equal(polls(), 3, 'a third poll');
  await poll((r) => r.respond(200, stream));
  assert.equal(polls(), 4, 'a failed poll does not end the waiting either');
  assert.deepEqual(observer.getCurrentResult().data, stream);

  mock.timers.tick(10 * 60_000);
  await settled();
  assert.equal(polls(), 4, 'once it plays, nothing is asked again');
  assert.ok(!server.log().includes('POST /api/instagram/activity'), 'no poll says the user is here');

  qc.setQueryData(key, embed('idle'));
  stop();
  mock.timers.tick(10 * 60_000);
  await settled();
  assert.equal(polls(), 4, 'stopped when the post is no longer shown');
  unsubscribe();
  qc.clear();
});

test('after a failed poll the next waits at least 10 s, doubling up to a minute, never at the 1 s floor', async () => {
  const server = fakeServer();
  const qc = client();
  mock.timers.enable({ apis: ['setTimeout'] });
  // A stale answer whose time has passed: on its own it is asked about again in a second.
  qc.setQueryData(playbackOptions(7).queryKey, embed('rate_limited', Date.now() - 5));
  const stop = keepAskingPlayback(qc, 7, {});
  const polls = () => server.log().filter((r) => r === 'GET /api/posts/7/playback').length;
  const answer = async (status: number, body: unknown) => {
    server.waiting('GET', '/api/posts/7/playback').respond(status, body);
    await settled();
  };
  const fails = () => answer(500, { error: 'Server down for a moment', code: 'INTERNAL' });
  const nextPollAfter = async (ms: number, n: number) => {
    mock.timers.tick(ms - 1);
    await settled();
    assert.equal(polls(), n - 1, `not before ${ms} ms`);
    mock.timers.tick(1);
    await settled();
    assert.equal(polls(), n, `after ${ms} ms`);
  };

  await nextPollAfter(1000, 1);
  await fails();
  for (const [ms, n] of [
    [10_000, 2],
    [20_000, 3],
    [40_000, 4],
    [60_000, 5],
    [60_000, 6],
  ]) {
    await nextPollAfter(ms, n);
    await fails();
  }
  // An answer ends the run of failures: after the next failure the wait starts at 10 s again.
  await nextPollAfter(60_000, 7);
  await answer(200, embed('idle'));
  await nextPollAfter(10_000, 8);
  await fails();
  await nextPollAfter(10_000, 9);
  stop();
  qc.clear();
});

test('a timer-driven ask that comes due while the page is hidden waits until it shows again (P52)', async () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  const show = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  try {
    const server = fakeServer();
    const qc = client();
    mock.timers.enable({ apis: ['setTimeout'] });
    const cancel = scheduleUnattendedRefetch(qc, 7, embed('idle'), {}, Date.now());
    mock.timers.tick(60_000);
    await settled();
    assert.deepEqual(server.log(), [], 'due, but nobody can see the post');
    show('hidden');
    await settled();
    assert.deepEqual(server.log(), [], 'still hidden');
    show('visible');
    await settled();
    assert.deepEqual(server.log(), ['GET /api/posts/7/playback'], 'asked as soon as it shows, once');
    show('hidden');
    show('visible');
    await settled();
    assert.equal(server.log().length, 1);
    cancel?.();

    // Called off while it waited for the page: nothing is asked when it shows.
    const later = scheduleUnattendedRefetch(qc, 8, embed('idle'), {}, Date.now());
    show('hidden');
    mock.timers.tick(60_000);
    later?.();
    show('visible');
    await settled();
    assert.equal(server.log().length, 1);
    qc.clear();
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});
