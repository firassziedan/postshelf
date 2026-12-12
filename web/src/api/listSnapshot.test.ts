import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { createQueryClient } from '../queryClient.ts';
import type { LibraryQuery, PostCard } from '../../../shared/types.ts';
import { PAGE_SIZE } from './keys.ts';
import { useBulk, useCommitImport, useUpdatePost } from './mutations.ts';
import { postIdsOptions, postsWindowOptions } from './postsQueries.ts';
import type { PostsPage } from './postsQueries.ts';
import { card as postCard, flush } from './testFixtures.ts';

// The list windows against a small in-memory model of the server (the same answers as the real routes, for
// the views used here): edits that take posts out of the view on screen must not shift the windows loaded
// after them (finding D3-3).

const realFetch = globalThis.fetch;
const clients: QueryClient[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const qc of clients.splice(0)) qc.clear();
});

const card = (id: number): PostCard => postCard(id, { captionPreview: '' });

/** `count` unwatched posts, newest first (ids 1..count), served the way the real API serves them. */
function modelServer(count: number) {
  const posts = Array.from({ length: count }, (_, i) => card(i + 1));
  const byId = new Map(posts.map((p) => [p.id, p]));
  const log: string[] = [];
  const inView = (view: string | null) => posts.filter((p) => (view === 'all' ? true : view === 'watched' ? p.watched : !p.watched));
  globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    log.push(`${method} ${path}`);
    const url = new URL(path, 'http://127.0.0.1:4317');
    const view = url.searchParams.get('view');
    if (method === 'GET' && url.pathname === '/api/posts/ids') return Response.json({ ids: inView(view).map((p) => p.id) });
    if (method === 'GET' && url.pathname === '/api/posts/cards') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').map(Number);
      return Response.json({ items: ids.flatMap((id) => byId.get(id) ?? []) });
    }
    if (method === 'GET' && url.pathname === '/api/posts') {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 200);
      const matching = inView(view);
      return Response.json({ total: matching.length, offset, items: matching.slice(offset, offset + limit) });
    }
    const patch = /^\/api\/posts\/(\d+)$/.exec(url.pathname);
    if (method === 'PATCH' && patch) {
      const post = byId.get(Number(patch[1]));
      assert.ok(post);
      post.watched = (JSON.parse(String(init.body)) as { watched: boolean }).watched;
      return Response.json({ ...post, caption: '', ownerName: null, ownerUrl: null, hashtags: [], note: '', watchedAt: 1, removedAt: null });
    }
    if (method === 'POST' && url.pathname === '/api/bulk') {
      const { selector } = JSON.parse(String(init.body)) as { selector: { ids: number[] } };
      for (const id of selector.ids) (byId.get(id) as PostCard).watched = true;
      return Response.json({ affected: selector.ids.length });
    }
    if (method === 'POST' && url.pathname === '/api/imports/3/commit') {
      // An import that brings in nothing new but flags the first 10 posts as watched elsewhere, say.
      for (const post of posts.slice(0, 10)) post.watched = true;
      return Response.json({});
    }
    if (method === 'GET' && (url.pathname === '/api/counts' || url.pathname === '/api/imports')) return Response.json({});
    throw new Error(`no route for ${method} ${path}`);
  }) as typeof fetch;
  return { ids: () => inView(null).map((p) => p.id), log };
}

function client() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(qc);
  const hooks = {} as {
    update: ReturnType<typeof useUpdatePost>;
    bulk: ReturnType<typeof useBulk>;
    commit: ReturnType<typeof useCommitImport>;
  };
  function Probe() {
    hooks.update = useUpdatePost();
    hooks.bulk = useBulk();
    hooks.commit = useCommitImport();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  return { qc, hooks };
}

const window = (qc: QueryClient, page: number, query: LibraryQuery = DEFAULT_QUERY) =>
  qc.getQueryData<PostsPage>(postsWindowOptions(query, page).queryKey);

test('posts marked watched in the unwatched view do not shift the windows loaded after them', async () => {
  const server = modelServer(2 * PAGE_SIZE + 50);
  const truth = server.ids();
  const { qc, hooks } = client();

  const first = await qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 0));
  assert.equal(first.total, truth.length);
  // Ticked one after another while working down the list, before the next window is needed.
  const ticked = first.items.slice(0, 30);
  for (const post of ticked) await hooks.update.mutateAsync({ postId: post.id, watched: true });
  assert.deepEqual(window(qc, 0)?.items.filter((c) => c.watched).map((c) => c.id), ticked.map((c) => c.id), 'they stay, flagged');

  const second = await qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 1));
  assert.equal(second.items[0]?.id, truth[PAGE_SIZE], 'window 1 starts right after the last post of window 0');
  const last = await qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 2));

  // Every slot of the list holds its post: none skipped, none left to a placeholder that never fills.
  const shown = [window(qc, 0), second, last].flatMap((page) => page?.items ?? []).map((c) => c.id);
  assert.deepEqual(shown, truth);
  assert.deepEqual([second.total, last.total], [truth.length, truth.length], 'one total for the whole list');
  assert.equal(server.log.filter((l) => l.startsWith('GET /api/posts/ids')).length, 1, 'one snapshot for the list');
});

test('a list with nothing in it asks for no cards', async () => {
  const server = modelServer(0);
  const { qc } = client();
  assert.deepEqual(await qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 0)), { total: 0, offset: 0, items: [] });
  assert.deepEqual(server.log, ['GET /api/posts/ids?']);
});

test('a bulk action takes a new snapshot, and the windows on screen are refetched from it', async () => {
  const server = modelServer(PAGE_SIZE + 20);
  const { qc, hooks } = client();
  const stops = [postIdsOptions(DEFAULT_QUERY), postsWindowOptions(DEFAULT_QUERY, 0), postsWindowOptions(DEFAULT_QUERY, 1)].map(
    (options) => new QueryObserver(qc, options as never).subscribe(() => {}),
  );
  await flush();
  assert.equal(window(qc, 1)?.items.length, 20);

  await hooks.bulk.mutateAsync({ selector: { ids: server.ids().slice(0, 50) }, action: { type: 'watched', value: true } });
  await flush();
  const now = server.ids();
  assert.equal(now.length, PAGE_SIZE + 20 - 50);
  assert.deepEqual(window(qc, 0)?.items.map((c) => c.id), now.slice(0, PAGE_SIZE), 'window 0 is the new list');
  assert.deepEqual(window(qc, 1)?.items, [], 'and window 1 is past its end');
  assert.equal(window(qc, 0)?.total, now.length);
  for (const stop of stops) stop();
});

test('a committed import, which refetches everything at once, also refetches the windows from a new snapshot', async () => {
  const server = modelServer(PAGE_SIZE + 20);
  const { qc, hooks } = client();
  // The windows are watched before the snapshot here, so they come first when everything is refetched.
  const stops = [postsWindowOptions(DEFAULT_QUERY, 0), postsWindowOptions(DEFAULT_QUERY, 1), postIdsOptions(DEFAULT_QUERY)].map(
    (options) => new QueryObserver(qc, options as never).subscribe(() => {}),
  );
  await flush();
  await hooks.commit.mutateAsync(3);
  await flush();
  const now = server.ids();
  assert.deepEqual(window(qc, 0)?.items.map((c) => c.id), now.slice(0, PAGE_SIZE));
  assert.deepEqual(window(qc, 1)?.items.map((c) => c.id), now.slice(PAGE_SIZE));
  assert.equal(window(qc, 1)?.total, now.length);
  for (const stop of stops) stop();
});

test('a snapshot that cannot be fetched is retried by the window that needs it, not by itself as well', async () => {
  const log: string[] = [];
  globalThis.fetch = (async (path: string) => {
    log.push(path);
    return new Response('Bad Gateway', { status: 502 });
  }) as typeof fetch;
  // Retries as the app's client makes them (two more tries), without the waiting.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
  clients.push(qc);
  const stop = new QueryObserver(qc, postsWindowOptions(DEFAULT_QUERY, 0)).subscribe(() => {});
  for (let i = 0; i < 50 && qc.getQueryState(postsWindowOptions(DEFAULT_QUERY, 0).queryKey)?.status !== 'error'; i++) await flush();
  assert.equal(qc.getQueryState(postsWindowOptions(DEFAULT_QUERY, 0).queryKey)?.status, 'error');
  assert.equal(log.filter((path) => path.startsWith('/api/posts/ids')).length, 3, 'three tries in all, so the error shows as soon as before');
  stop();
});

test('a snapshot whose only observer leaves mid-fetch (a layout switch) is not cancelled under the window waiting for it', async () => {
  const requests: { path: string; aborted: boolean }[] = [];
  globalThis.fetch = ((path: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const request = { path, aborted: false };
      requests.push(request);
      init.signal?.addEventListener('abort', () => {
        request.aborted = true;
        reject(init.signal?.reason);
      });
      const body = path.startsWith('/api/posts/ids') ? { ids: [1, 2, 3] } : { items: [card(1), card(2), card(3)] };
      setTimeout(() => resolve(Response.json(body)), 40);
    })) as typeof fetch;
  // The app's own client, whose retry waits a second: a window failed by a cancelled snapshot would show it.
  const qc = createQueryClient({ info() {}, error() {} } as never);
  clients.push(qc);
  const window0 = postsWindowOptions(DEFAULT_QUERY, 0);
  const watch = (options: unknown) => new QueryObserver(qc, options as never).subscribe(() => {});

  const progressStrip = watch(window0);
  const gridWindow = watch(window0);
  const gridSnapshot = watch(postIdsOptions(DEFAULT_QUERY));
  await flush();
  // The grid gives way to the list, within the snapshot's fetch: the snapshot loses its only observer, and the
  // list's observers join in. Window 0 stays watched throughout.
  gridWindow();
  gridSnapshot();
  const listWindow = watch(window0);
  const listSnapshot = watch(postIdsOptions(DEFAULT_QUERY));

  const started = Date.now();
  while (qc.getQueryState(window0.queryKey)?.status === 'pending' && Date.now() - started < 3000) await flush();
  const state = qc.getQueryState(window0.queryKey);
  assert.equal(state?.status, 'success', String(state?.fetchFailureReason ?? ''));
  assert.ok(Date.now() - started < 500, `window 0 waited ${Date.now() - started} ms: a cancelled snapshot makes it retry after a second`);
  assert.deepEqual(requests.filter((r) => r.aborted), [], 'nothing was cancelled');
  assert.equal(requests.filter((r) => r.path.startsWith('/api/posts/ids')).length, 1, 'one snapshot request in all');
  assert.equal(qc.getQueryData<PostsPage>(window0.queryKey)?.items.length, 3);
  for (const stop of [progressStrip, listWindow, listSnapshot]) stop();
});
