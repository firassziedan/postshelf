import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { PostDetail } from '../../../shared/types.ts';
import { countsOptions, postIdsOptions, postOptions, postsWindowOptions } from '../api/hooks.ts';
import type { PostsPage } from '../api/hooks.ts';
import { card, detailOf } from '../api/testHarness.ts';
import { applyCardPatches, editsOf } from './cardPatches.ts';

// A `cards` event from the server patches the cached cards and details in place: the list on screen keeps its posts
// and its order, and nothing is fetched again.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function setup() {
  const fetched: string[] = [];
  globalThis.fetch = (async (path: string) => {
    fetched.push(path);
    return Response.json({});
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const list = postsWindowOptions(DEFAULT_QUERY, 0);
  qc.setQueryData(postIdsOptions(DEFAULT_QUERY).queryKey, { ids: [1, 2] });
  qc.setQueryData(list.queryKey, { total: 2, offset: 0, items: [card(1), card(2)] } satisfies PostsPage);
  qc.setQueryData(postOptions('sc1').queryKey, detailOf(card(1)));
  // Someone is watching the list, so an invalidation would refetch it.
  const unsubscribe = new QueryObserver(qc, list).subscribe(() => {});
  return {
    qc,
    fetched,
    unsubscribe,
    cards: () => qc.getQueryData<PostsPage>(list.queryKey)?.items ?? [],
    page: () => qc.getQueryData<PostsPage>(list.queryKey),
    detail: () => qc.getQueryData<PostDetail>(postOptions('sc1').queryKey),
  };
}

test('a patch lands in the cached list window and in the cached detail', () => {
  const s = setup();
  applyCardPatches(s.qc, [{ id: 1, thumbVersion: 1_700_000_123, igStatus: 'ok', isPrivate: true, mediaType: 2 }]);
  const [first, second] = s.cards();
  assert.equal(first.thumbVersion, 1_700_000_123);
  assert.equal(first.igStatus, 'ok');
  assert.equal(first.isPrivate, true);
  assert.equal(first.mediaType, 2);
  assert.equal(first.captionPreview, 'caption 1', 'the rest of the card is as it was');
  assert.deepEqual(second, card(2), 'the other post is untouched');
  const detail = s.detail();
  assert.equal(detail?.thumbVersion, 1_700_000_123);
  assert.equal(detail?.igStatus, 'ok');
  assert.equal(detail?.caption, 'caption 1');
  s.unsubscribe();
});

test('several patches at once, each to its own post', () => {
  const s = setup();
  applyCardPatches(s.qc, [
    { id: 2, downloadState: 'queued' },
    { id: 1, downloadState: 'done' },
    { id: 2, downloadState: 'downloading' },
  ]);
  assert.deepEqual(
    s.cards().map((c) => [c.id, c.downloadState]),
    [
      [1, 'done'],
      [2, 'downloading'],
    ],
  );
  assert.equal(s.detail()?.downloadState, 'done');
  s.unsubscribe();
});

test('patches for posts that are not cached are ignored, and nothing is fetched again', async () => {
  const s = setup();
  const before = s.page();
  const detailBefore = s.detail();
  applyCardPatches(s.qc, [{ id: 99, igStatus: 'unavailable' }]);
  assert.equal(s.page(), before, 'the cached window is the same object');
  assert.equal(s.detail(), detailBefore);
  assert.equal(s.cards().length, 2, 'no card was added');

  applyCardPatches(s.qc, [{ id: 1, igStatus: 'unavailable' }, { id: 42, thumbVersion: 5 }]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(s.cards()[0].igStatus, 'unavailable');
  assert.deepEqual(s.fetched, []);
  assert.equal(s.qc.isFetching(), 0);
  s.unsubscribe();
});

test('a download that ends, fails or is deleted reads the detail and the counts again where shown; queued and downloading do not', async () => {
  const s = setup();
  const detail = s.detail();
  globalThis.fetch = (async (path: string) => {
    s.fetched.push(path);
    return Response.json(path === '/api/posts/sc1' ? detail : {});
  }) as typeof fetch;
  const watching = [new QueryObserver(s.qc, postOptions('sc1')), new QueryObserver(s.qc, countsOptions())].map((o) => o.subscribe(() => {}));
  await new Promise((resolve) => setTimeout(resolve, 10)); // their first fetch, on mount
  s.fetched.length = 0;

  applyCardPatches(s.qc, [{ id: 1, downloadState: 'queued' }, { id: 1, downloadState: 'downloading' }]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(s.fetched, [], 'nothing a patch cannot carry changed');

  applyCardPatches(s.qc, [{ id: 1, downloadState: 'done' }, { id: 2, downloadState: 'done' }]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(s.fetched.sort(), ['/api/counts', '/api/posts/sc1'], "the shown post's detail (its size) and the counts, once");
  assert.equal(s.cards()[0].downloadState, 'done');
  for (const off of watching) off();
  s.unsubscribe();
});

test('a two-patch event notifies the observer of the window that holds both posts once', () => {
  const s = setup();
  let notified = 0;
  const stop = new QueryObserver(s.qc, postsWindowOptions(DEFAULT_QUERY, 0)).subscribe(() => notified++);
  applyCardPatches(s.qc, [{ id: 1, thumbVersion: 7 }, { id: 2, igStatus: 'ok' }]);
  assert.equal(notified, 1);
  const [first, second] = s.cards();
  assert.deepEqual([first.thumbVersion, second.igStatus], [7, 'ok']);
  stop();
  s.unsubscribe();
});

test('an invalidated window keeps its out-of-date mark whether or not it holds the post; a fresh one gets none', async () => {
  const s = setup();
  const other = postsWindowOptions({ ...DEFAULT_QUERY, view: 'all' }, 0);
  const third = postsWindowOptions({ ...DEFAULT_QUERY, view: 'watched' }, 0);
  s.qc.setQueryData(other.queryKey, { total: 1, offset: 0, items: [card(3)] } satisfies PostsPage);
  s.qc.setQueryData(third.queryKey, { total: 1, offset: 0, items: [card(1)] } satisfies PostsPage);
  const shown = postsWindowOptions(DEFAULT_QUERY, 0).queryKey;
  await s.qc.invalidateQueries({ queryKey: shown, exact: true, refetchType: 'none' });
  await s.qc.invalidateQueries({ queryKey: other.queryKey, refetchType: 'none' });

  applyCardPatches(s.qc, [{ id: 1, igStatus: 'unavailable' }]);
  assert.equal(s.cards()[0].igStatus, 'unavailable', 'the invalidated window that holds the post is patched');
  assert.equal(s.qc.getQueryState(shown)?.isInvalidated, true, 'and is still out of date');
  assert.equal(s.qc.getQueryState(other.queryKey)?.isInvalidated, true, 'the one without the post is still out of date');
  assert.equal(s.qc.getQueryData<PostsPage>(third.queryKey)?.items[0].igStatus, 'unavailable');
  assert.equal(s.qc.getQueryState(third.queryKey)?.isInvalidated, false, 'a window that was up to date is not marked');
  s.unsubscribe();
});

test('a window that holds none of the posts is not written', () => {
  const s = setup();
  const other = postsWindowOptions({ ...DEFAULT_QUERY, view: 'all' }, 0);
  const page = { total: 1, offset: 0, items: [card(3)] } satisfies PostsPage;
  s.qc.setQueryData(other.queryKey, page, { updatedAt: 1 });
  applyCardPatches(s.qc, [{ id: 1, thumbVersion: 9 }, { id: 2, thumbVersion: 9 }]);
  assert.equal(s.qc.getQueryState(other.queryKey)?.dataUpdatedAt, 1, 'its time did not move');
  assert.equal(s.qc.getQueryData(other.queryKey), page, 'it is the same object');
  assert.equal(s.cards()[0].thumbVersion, 9);
  s.unsubscribe();
});

test('two patches of the same post in one event merge into one edit, the later one winning', () => {
  const edits = editsOf([
    { id: 2, downloadState: 'queued', thumbVersion: 3 },
    { id: 1, igStatus: 'ok' },
    { id: 2, downloadState: 'downloading' },
  ]);
  assert.deepEqual([...edits.keys()], [2, 1]);
  assert.deepEqual(edits.get(2)?.change(card(2)), { downloadState: 'downloading', thumbVersion: 3 });
  assert.deepEqual(edits.get(1)?.change(card(1)), { igStatus: 'ok' });
});
