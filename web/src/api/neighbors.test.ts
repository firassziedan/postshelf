import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { PostCard } from '../../../shared/types.ts';
import { PAGE_SIZE } from './keys.ts';
import { neighborIdOptions } from './neighbors.ts';
import { postsWindowOptions } from './postsQueries.ts';
import type { PostsPage } from './postsQueries.ts';
import { card as postCard } from './testFixtures.ts';

// How the popup makes sure of the post before or after the one it shows, which it then opens by its library id
// (A19): from a list window that is already loaded when it can, from the server (one small request) when not.

const realFetch = globalThis.fetch;
const clients: QueryClient[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const qc of clients.splice(0)) qc.clear();
});

const card = (id: number): PostCard => postCard(id, { captionPreview: '' });

function setup(answer: (id: number) => PostCard | undefined = card) {
  const requests: string[] = [];
  globalThis.fetch = (async (path: string) => {
    requests.push(path);
    const ids = (new URL(path, 'http://127.0.0.1:4317').searchParams.get('ids') ?? '').split(',').map(Number);
    return Response.json({ items: ids.flatMap((id) => answer(id) ?? []) });
  }) as typeof fetch;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(qc);
  const loadWindow = (page: number, items: PostCard[]) =>
    qc.setQueryData(postsWindowOptions(DEFAULT_QUERY, page).queryKey, { total: 1000, offset: page * PAGE_SIZE, items } satisfies PostsPage);
  return { qc, requests, loadWindow };
}

test('a neighbour in a window that is loaded is found without asking the server', async () => {
  const { qc, requests, loadWindow } = setup();
  loadWindow(0, [card(7), card(8), card(9)]);
  assert.equal(await qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, 2, 9)), 9);
  assert.deepEqual(requests, []);
});

test('the window is found from the neighbour\'s position in the list', async () => {
  const { qc, requests, loadWindow } = setup();
  loadWindow(1, [card(500), card(501)]);
  assert.equal(await qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, PAGE_SIZE + 1, 501)), 501);
  assert.deepEqual(requests, []);
});

test('a neighbour whose window is not loaded is asked for by id, once', async () => {
  const { qc, requests } = setup();
  assert.equal(await qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, 450, 42)), 42);
  assert.equal(await qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, 450, 42)), 42);
  assert.deepEqual(requests, ['/api/posts/cards?ids=42']);
});

test('a loaded window that does not hold the post at that position is not trusted', async () => {
  const { qc, requests, loadWindow } = setup();
  loadWindow(0, [card(7), card(9)]); // post 8 was left out of the window, so 9 sits where 8 should be
  assert.equal(await qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, 1, 8)), 8);
  assert.deepEqual(requests, ['/api/posts/cards?ids=8']);
});

test('a post the server no longer has is an error that says so', async () => {
  const { qc } = setup(() => undefined);
  await assert.rejects(qc.fetchQuery(neighborIdOptions(DEFAULT_QUERY, 3, 99)), {
    status: 404,
    message: 'That post is no longer in the library.',
  });
});
