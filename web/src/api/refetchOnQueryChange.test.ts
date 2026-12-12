import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery, PostCard } from '../../../shared/types.ts';
import { postIdsOptions, postsWindowOptions, refetchListsOnQueryChange } from './postsQueries.ts';
import type { PostsPage } from './postsQueries.ts';
import { card as postCard } from './testFixtures.ts';

// What happens to the lists when the query on screen changes: a list never comes back from the cache out of
// date, and nothing is fetched twice. The grid and the list component do this with one window observer, one
// snapshot observer and the effect that calls refetchListsOnQueryChange (see usePostsWindow); here the same
// observers are moved from query to query by hand, against a small in-memory server.

const realFetch = globalThis.fetch;
const clients: QueryClient[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const qc of clients.splice(0)) qc.clear();
});

const card = (id: number): PostCard => postCard(id, { captionPreview: '' });

const UNWATCHED: LibraryQuery = DEFAULT_QUERY;
const ALL: LibraryQuery = { ...DEFAULT_QUERY, view: 'all' };
const idsPath = (query: LibraryQuery) => `/api/posts/ids?${serializeLibraryQuery(query)}`;
const cardsPath = (ids: number[]) => `/api/posts/cards?ids=${ids.join(',')}`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Posts 1..40; those in `watched` are out of the Unwatched view. */
function server() {
  const requests: string[] = [];
  const watched = new Set<number>(range(31, 40));
  const inView = (view: string | null) => range(1, 40).filter((id) => view === 'all' || !watched.has(id));
  globalThis.fetch = (async (path: string) => {
    requests.push(path);
    const url = new URL(path, 'http://127.0.0.1:4317');
    if (url.pathname === '/api/posts/ids') return Response.json({ ids: inView(url.searchParams.get('view')) });
    if (url.pathname === '/api/posts/cards')
      return Response.json({ items: (url.searchParams.get('ids') ?? '').split(',').map((id) => card(Number(id))) });
    throw new Error(`no route for ${path}`);
  }) as typeof fetch;
  return { requests, watched, inView, count: (path: string) => requests.filter((r) => r === path).length };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

/** The observers a list component holds, and what it does when its query changes. */
function screen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(qc);
  let query = UNWATCHED;
  const window = new QueryObserver(qc, postsWindowOptions(query, 0) as never);
  const snapshot = new QueryObserver(qc, postIdsOptions(query) as never);
  const stops = [window.subscribe(() => {}), snapshot.subscribe(() => {})];
  refetchListsOnQueryChange(qc, serializeLibraryQuery(query).toString());
  return {
    qc,
    /** The component's render with a new query, then its effects: the observers move, then the lists are refreshed. */
    async show(next: LibraryQuery) {
      query = next;
      window.setOptions(postsWindowOptions(query, 0) as never);
      snapshot.setOptions(postIdsOptions(query) as never);
      refetchListsOnQueryChange(qc, serializeLibraryQuery(query).toString());
      await flush();
    },
    shownIds: () => qc.getQueryData<PostsPage>(postsWindowOptions(query, 0).queryKey)?.items.map((c) => c.id),
    stop: () => stops.forEach((stop) => stop()),
  };
}

test('the first list shown is fetched once, and nothing else is refetched on its account', async () => {
  const api = server();
  const view = screen();
  await flush();
  assert.equal(api.count(idsPath(UNWATCHED)), 1);
  assert.equal(api.count(cardsPath(api.inView('unwatched'))), 1);
  assert.equal(api.requests.length, 2);
  view.stop();
});

test('switching to a query shows its list from one new snapshot and one request for its cards', async () => {
  const api = server();
  const view = screen();
  await flush();

  await view.show(ALL);
  assert.deepEqual(view.shownIds(), range(1, 40));
  assert.equal(api.count(idsPath(ALL)), 1, 'one snapshot for the new query');
  assert.equal(api.count(cardsPath(range(1, 40))), 1, 'and its cards fetched once');
  assert.equal(api.count(idsPath(UNWATCHED)), 1, 'the list that went off screen is not fetched again');
  assert.equal(api.requests.length, 4);
  view.stop();
});

test('coming back to a list takes a fresh snapshot, once, and shows the cards of that', async () => {
  const api = server();
  const view = screen();
  await flush();
  await view.show(ALL);

  // Posts 1 and 2 were marked watched meanwhile (in another tab, by an import...): the Unwatched list has changed.
  api.watched.add(1).add(2);
  await view.show(UNWATCHED);

  assert.equal(api.count(idsPath(UNWATCHED)), 2, 'a second snapshot of the list, not a third');
  assert.deepEqual(view.shownIds(), api.inView('unwatched'));
  assert.equal(view.shownIds()?.includes(1), false, 'not the list as it was when it was left');
  assert.equal(api.count(cardsPath(api.inView('unwatched'))), 1, 'one request for the cards of the new snapshot');
  assert.equal(api.count(idsPath(ALL)), 1, 'the list that went off screen is left alone');
  assert.equal(api.requests.length, 6);
  view.stop();
});

test('a list that stays on screen is never refetched', async () => {
  const api = server();
  const view = screen();
  await flush();
  const before = api.requests.length;
  // The same query again (a re-render, an edit): no snapshot, no cards.
  await view.show(UNWATCHED);
  await view.show(UNWATCHED);
  assert.equal(api.requests.length, before);
  view.stop();
});
