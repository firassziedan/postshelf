import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import type { EmbedReason, Playback } from '../../../shared/instagram.ts';
import { playbackOptions } from '../api/playback.ts';
import { fakeServer, flush, resetHarness } from '../api/testHarness.ts';
import { createLookAhead } from './triageLookAhead.ts';

// Ruling P51: the playback of the next 3 posts is asked for one at a time, unattended, once the shown post's own has
// settled, and a look-ahead that leaves the window is given up. Ruling P52: nothing is asked while the page is hidden.

const stream: Playback = { source: 'stream', items: [] };
const embed = (reason: EmbedReason): Playback => ({ source: 'embed', reason, message: '', retryAt: null });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

/** A page whose visibility the test sets (the look-ahead reads `document.visibilityState`). */
function fakePage(state: DocumentVisibilityState = 'visible') {
  const doc = Object.assign(new EventTarget(), { visibilityState: state });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  return (next: DocumentVisibilityState) => {
    doc.visibilityState = next;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
}

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  resetHarness();
});

/** The playback requests still waiting for an answer, as their paths. */
const asking = (server: ReturnType<typeof fakeServer>) =>
  server
    .pending()
    .filter((r) => r.startsWith('GET /api/posts/'))
    .map((r) => r.slice(4));

/** What the player of the shown post does: the activity ping, then the playback, answered with `answer`. */
async function showPlays(server: ReturnType<typeof fakeServer>, qc: QueryClient, id: number, answer: Playback = stream, feed = true) {
  const done = qc.fetchQuery(playbackOptions(id, { feed })).catch(() => {});
  await flush();
  server.waiting('POST', '/api/instagram/activity').respond(204);
  await flush();
  server.waiting('GET', `/api/posts/${id}/playback`).respond(200, answer);
  await done;
  await flush();
}

const answer = async (server: ReturnType<typeof fakeServer>, id: number, status = 200, body: unknown = stream) => {
  server.waiting('GET', `/api/posts/${id}/playback`).respond(status, body);
  await flush();
};

test('nothing is asked ahead until the shown post plays; then the next posts one at a time, unattended, by their feed page', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3, 4], true);
  await flush();
  assert.deepEqual(server.log(), [], 'the shown post has no answer yet');

  await showPlays(server, qc, 1);
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);
  await answer(server, 2);
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1']);
  await answer(server, 3);
  assert.deepEqual(asking(server), ['/api/posts/4/playback?feed=1']);
  await answer(server, 4);
  assert.deepEqual(asking(server), []);
  await flush();

  const playbacks = server.log().filter((r) => r.includes('/playback'));
  assert.deepEqual(playbacks, [1, 2, 3, 4].map((id) => `GET /api/posts/${id}/playback?feed=1`), 'each asked once, in order');
  assert.deepEqual(server.log().filter((r) => r.includes('activity')), ['POST /api/instagram/activity'], 'only the shown post said the user is here');
  ahead.close();
});

test('without feed (a sort other than newest saved) the posts are asked for on their own', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2], false);
  await showPlays(server, qc, 1, stream, false);
  assert.deepEqual(asking(server), ['/api/posts/2/playback']);
  ahead.close();
});

test('a failed shown post still lets the look-ahead go on, and a post answered already is not asked again', async () => {
  const server = fakeServer();
  const qc = client();
  qc.setQueryData(playbackOptions(2).queryKey, stream);
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3], true);
  const done = qc.fetchQuery(playbackOptions(1, { feed: true })).catch(() => {});
  await flush();
  server.waiting('POST', '/api/instagram/activity').respond(204);
  await flush();
  await answer(server, 1, 500, { error: 'boom', code: 'INTERNAL' });
  await done;
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1'], '2 is fresh in the cache: straight on to 3');
  ahead.close();
});

test('stepping gives up a look-ahead that left the window, keeps one still in it, and waits for the new post to play', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3, 4], true);
  await showPlays(server, qc, 1);
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);

  // → : post 2 is shown now. Its look-ahead request is the one the player joins; nothing else starts meanwhile.
  ahead.show(2, [3, 4, 5], true);
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1'], 'kept: it is the shown post now');
  await answer(server, 2);
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1']);

  // ← : 3 is still in the window.
  ahead.show(1, [2, 3, 4], true);
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1'], 'still in the window: kept');

  // A jump far away (a click in the upcoming strip): 3 is given up, and nothing is asked before 20 plays.
  ahead.show(20, [21, 22, 23], true);
  await flush();
  assert.deepEqual(asking(server), [], 'given up (its request aborted)');
  await showPlays(server, qc, 20);
  assert.deepEqual(asking(server), ['/api/posts/21/playback?feed=1']);

  // Back where 3 was given up: 21 is given up in turn, and 3 is asked again, since it never got an answer.
  ahead.show(2, [3, 4, 5], true);
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1']);
  ahead.close();
});

test('at most one look-ahead request at a time, besides the shown post\'s', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3, 4], true);
  await showPlays(server, qc, 1);
  for (let i = 0; i < 5; i++) {
    ahead.show(1, [2, 3, 4], true);
    await flush();
  }
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);
  ahead.close();
});

test('a post is asked ahead once: a failure is not asked again by the look-ahead', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3], true);
  await showPlays(server, qc, 1);
  await answer(server, 2, 500, { error: 'boom', code: 'INTERNAL' });
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1'], 'on to the next one');
  await answer(server, 3);
  ahead.show(1, [2, 3], true);
  await flush();
  assert.deepEqual(asking(server), [], 'the failed one is left for its player to ask, when it is shown');
  assert.equal(server.log().filter((r) => r.startsWith('GET /api/posts/2/')).length, 1);
  ahead.close();
});

test('nothing is asked ahead while the shown post waits on Instagram (it would not be asked either)', async () => {
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  for (const reason of ['idle', 'not_connected', 'paused', 'budget', 'rate_limited'] as const) {
    qc.removeQueries();
    ahead.show(null, [], true);
    ahead.show(1, [2, 3], true);
    await showPlays(server, qc, 1, embed(reason));
    assert.deepEqual(asking(server), [], reason);
  }
  // Once it plays (its player asked again), the look-ahead goes on.
  qc.setQueryData(playbackOptions(1).queryKey, stream);
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);
  ahead.close();
});

test('nothing is asked ahead while the page is hidden; it goes on once the page shows again (P52)', async () => {
  const setPage = fakePage('visible');
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3], true);
  setPage('hidden');
  await showPlays(server, qc, 1);
  assert.deepEqual(asking(server), [], 'hidden');
  setPage('visible');
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);
  setPage('hidden');
  await answer(server, 2);
  assert.deepEqual(asking(server), [], 'the one under way finished, and no next one while hidden');
  setPage('visible');
  await flush();
  assert.deepEqual(asking(server), ['/api/posts/3/playback?feed=1']);
  ahead.close();
});

test('close gives up the look-ahead under way and asks nothing more', async () => {
  const setPage = fakePage('visible');
  const server = fakeServer();
  const qc = client();
  const ahead = createLookAhead(qc);
  ahead.show(1, [2, 3], true);
  await showPlays(server, qc, 1);
  assert.deepEqual(asking(server), ['/api/posts/2/playback?feed=1']);
  ahead.close();
  await flush();
  assert.deepEqual(asking(server), [], 'aborted');
  setPage('hidden');
  setPage('visible');
  qc.setQueryData(playbackOptions(1).queryKey, stream);
  await flush();
  assert.equal(server.log().filter((r) => r.includes('/playback')).length, 2, 'nothing after close');
});
