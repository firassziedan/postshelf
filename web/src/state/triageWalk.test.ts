import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery, TriageResume } from '../../../shared/types.ts';
import { PAGE_SIZE, postIdsOptions, postsWindowOptions, queryKeys } from '../api/hooks.ts';
import type { PostsPage } from '../api/hooks.ts';
import { patchCached } from '../api/optimistic.ts';
import { card, fakeServer, flush, resetHarness } from '../api/testHarness.ts';
import { createTriageWalk } from './triageWalk.ts';

// Rulings P55 and P56: triage opens on a fresh list, and never moves the saved place for a post the user did not go to.

afterEach(resetHarness);

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
type Server = ReturnType<typeof fakeServer>;

/** A client holding the list as the library loaded it a while ago: posts 1–10, in a snapshot and its first window. */
function staleLibrary(query: LibraryQuery = DEFAULT_QUERY) {
  const qc = client();
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  qc.setQueryData(postIdsOptions(query).queryKey, { ids });
  qc.setQueryData(postsWindowOptions(query, 0).queryKey, { total: ids.length, offset: 0, items: ids.map((id) => card(id)) });
  return qc;
}

/** The two answers triage waits for when it opens: the list as it is now, and where it stopped. */
async function answerOpening(server: Server, ids: number[], resume: TriageResume | null | 'fails') {
  await flush();
  server.waiting('GET', '/api/posts/ids').respond(200, { ids });
  if (resume === 'fails') server.waiting('GET', '/api/triage/position').respond(500, { error: 'The server is unwell', code: 'INTERNAL' });
  else server.waiting('GET', '/api/triage/position').respond(200, resume);
  await flush();
  await flush(); // a position save due now (no delay in these tests) has gone out
}

/** The posts sent as triage's position, in order. */
const saved = (server: Server) => server.bodies('PUT', '/api/triage/position').map((body) => (body as { postId: number }).postId);

test('reopening triage takes the list afresh: posts watched since it was loaded are gone, it starts at post 8, and post 1 is never saved', async () => {
  const server = fakeServer();
  const qc = staleLibrary();
  // Posts 1–7 were marked watched in an earlier visit, which saved post 8 as the place to go on from. In the server's
  // fresh Unwatched list post 8 is first, so it has nothing to offer (null): starting at the top is going on.
  const walk = createTriageWalk(qc, DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await flush();
  assert.deepEqual(walk.getState().list, { status: 'loading' }, 'the cached list is not shown while the fresh one loads');
  assert.equal(walk.getState().shown, null, 'no stale post shown');
  assert.deepEqual(server.log(), ['GET /api/posts/ids?', 'GET /api/triage/position']);

  await answerOpening(server, [8, 9, 10], null);
  assert.deepEqual(walk.getState().list, { status: 'ready', ids: [8, 9, 10] });
  assert.deepEqual(walk.getState().shown, { id: 8, index: 0 });
  assert.deepEqual(qc.getQueryData(postIdsOptions(DEFAULT_QUERY).queryKey), { ids: [8, 9, 10] }, 'the cached snapshot is the fresh one');
  assert.equal(qc.getQueryState(postsWindowOptions(DEFAULT_QUERY, 0).queryKey), undefined, 'its windows are dropped');
  assert.deepEqual(saved(server), [8], 'post 8 saved, never post 1');

  walk.step('next');
  await flush();
  assert.deepEqual(saved(server), [8, 9]);
  walk.close();
});

test('the fresh list of another filter is taken with that filter, and its windows alone are dropped', async () => {
  const server = fakeServer();
  const folder: LibraryQuery = { ...DEFAULT_QUERY, folderId: 3 };
  const qc = staleLibrary(DEFAULT_QUERY);
  qc.setQueryData(postIdsOptions(folder).queryKey, { ids: [4, 5] });
  qc.setQueryData(postsWindowOptions(folder, 0).queryKey, { total: 2, offset: 0, items: [card(4), card(5)] });
  const walk = createTriageWalk(qc, folder, { delayMs: 0 });
  walk.open();
  await flush();
  assert.deepEqual(server.log(), ['GET /api/posts/ids?folder=3', 'GET /api/triage/position?folder=3']);
  server.waiting('GET', '/api/posts/ids').respond(200, { ids: [5] });
  server.waiting('GET', '/api/triage/position').respond(200, null);
  await flush();
  assert.deepEqual(walk.getState().shown, { id: 5, index: 0 });
  assert.equal(qc.getQueryState(postsWindowOptions(folder, 0).queryKey), undefined, "the folder's windows are dropped");
  const unwatched = qc.getQueryState(postsWindowOptions(DEFAULT_QUERY, 0).queryKey);
  assert.ok(unwatched?.data !== undefined && !unwatched.isInvalidated, 'the Unwatched list is left as it was');
  walk.close();
});

test('after triage opens and one post is edited, no cached window of the list holds a slice of the old snapshot', async () => {
  const server = fakeServer();
  const qc = staleLibrary();
  const ids = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => i + 1);
  qc.setQueryData(postIdsOptions(DEFAULT_QUERY).queryKey, { ids });
  qc.setQueryData(postsWindowOptions(DEFAULT_QUERY, 1).queryKey, { total: ids.length, offset: PAGE_SIZE, items: ids.slice(PAGE_SIZE).map((id) => card(id)) });
  const walk = createTriageWalk(qc, DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await answerOpening(server, [8, 9, 10], null);
  patchCached(qc, 8, () => ({ watched: true })); // W on the first post shown: every cached window is patched

  const search = serializeLibraryQuery(DEFAULT_QUERY).toString();
  const windows = qc.getQueriesData<PostsPage>({ queryKey: [...queryKeys.postCards, search] });
  assert.deepEqual(
    windows.filter(([, page]) => page !== undefined && page.total !== 3).map(([key]) => key),
    [],
    'no window of the old snapshot is left',
  );
  const shown = qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 0)); // the library (or the strip) shows the list again
  await flush();
  server.waiting('GET', '/api/posts/cards?ids=8,9,10').respond(200, { items: [card(8), card(9), card(10)] });
  const page = await shown;
  assert.deepEqual([page.total, page.items.map((c) => c.id)], [3, [8, 9, 10]], 'it slices the fresh snapshot');
  walk.close();
});

test('the resume read failing: start at the top, but the saved place stays until the user steps (P56)', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await answerOpening(server, [8, 9, 10], 'fails');
  assert.equal(walk.getState().resumeFailed, true);
  assert.deepEqual(walk.getState().shown, { id: 8, index: 0 });
  assert.deepEqual(saved(server), [], 'no PUT for a post the user did not choose');

  walk.step('next');
  await flush();
  assert.deepEqual(saved(server), [9], 'saved once the user moves on');
  walk.close();
});

test('the saved post missing from the fresh list (offerIndex -1): start at the top, and nothing is saved until the user steps (P56)', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await answerOpening(server, [8, 9, 10], { postId: 99, index: 3, updatedAt: 1000 });
  assert.equal(walk.getState().offer, null);
  assert.deepEqual(walk.getState().shown, { id: 8, index: 0 });
  assert.deepEqual(saved(server), []);

  walk.jump(10);
  await flush();
  assert.deepEqual(walk.getState().shown, { id: 10, index: 2 });
  assert.deepEqual(saved(server), [10]);
  walk.close();
});

test('nothing is saved while the resume prompt shows; the answer saves the post it goes to', async () => {
  for (const [answer, expected] of [
    ['resume', 9],
    ['startFromTop', 8],
  ] as const) {
    const server = fakeServer();
    const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
    walk.open();
    await answerOpening(server, [8, 9, 10], { postId: 9, index: 1, updatedAt: 1000 });
    assert.deepEqual(walk.getState().offer, { postId: 9, index: 1, updatedAt: 1000 }, 'placed in the fresh list');
    assert.equal(walk.getState().shown, null);
    assert.equal(walk.step('next'), false, 'no stepping before the answer');
    await flush();
    assert.deepEqual(saved(server), [], answer);

    walk[answer]();
    await flush();
    assert.equal(walk.getState().offer, null);
    assert.equal(walk.getState().shown?.id, expected);
    assert.deepEqual(saved(server), [expected], answer);
    walk.close();
  }
});

test('leaving saves the post shown at once; answers that come after leaving change nothing', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 60_000 });
  walk.open();
  await answerOpening(server, [8, 9, 10], null);
  assert.deepEqual(saved(server), [], 'waiting for the delay');
  walk.step('next');
  walk.close();
  await flush();
  assert.deepEqual(saved(server), [9], 'sent as triage is left');

  const late = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  late.open();
  late.close();
  await answerOpening(server, [8, 9, 10], null);
  assert.deepEqual(late.getState().list, { status: 'loading' });
  assert.deepEqual(saved(server), [9]);
});

test('a list that cannot be loaded says so, and Try again takes it afresh', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await flush();
  server.waiting('GET', '/api/posts/ids').respond(500, { error: 'The library is busy', code: 'INTERNAL' });
  server.waiting('GET', '/api/triage/position').respond(200, null);
  await flush();
  const state = walk.getState();
  assert.equal(state.list.status, 'failed');
  assert.equal(state.list.status === 'failed' && (state.list.error as Error).message, 'The library is busy');
  assert.equal(state.shown, null);

  walk.retry();
  await answerOpening(server, [8, 9, 10], null);
  assert.deepEqual(walk.getState().shown, { id: 8, index: 0 });
  walk.close();
});

test('an empty list shows nothing and saves nothing', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  walk.open();
  await answerOpening(server, [], null);
  assert.deepEqual(walk.getState().list, { status: 'ready', ids: [] });
  assert.equal(walk.getState().shown, null);
  assert.equal(walk.step('next'), false);
  assert.deepEqual(saved(server), []);
  walk.close();
});

test('stepping stops at both ends; subscribers hear every change', async () => {
  const server = fakeServer();
  const walk = createTriageWalk(staleLibrary(), DEFAULT_QUERY, { delayMs: 0 });
  let heard = 0;
  const stop = walk.subscribe(() => heard++);
  walk.open();
  await answerOpening(server, [8, 9], null);
  const before = heard;
  assert.ok(before > 0);
  assert.equal(walk.step('prev'), false);
  assert.equal(walk.step('next'), true);
  assert.equal(walk.step('next'), false);
  assert.deepEqual(walk.getState().shown, { id: 9, index: 1 });
  assert.equal(heard, before + 1, 'only the step that moved');
  stop();
  walk.close();
});
