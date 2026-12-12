import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { PostCard } from '../../../shared/types.ts';
import { PAGE_SIZE, postsWindowOptions } from './hooks.ts';
import type { PostsPage } from './hooks.ts';
import { card as postCard } from './testFixtures.ts';
import { useListWindows } from './useListWindows.ts';

// Every post saved at the same moment, with no caption.
const card = (id: number): PostCard => postCard(id, { captionPreview: '', savedAt: 1_700_000_000 });

const TOTAL = 2 * PAGE_SIZE + 50;
const page = (index: number): PostsPage => {
  const items = Array.from({ length: Math.min(PAGE_SIZE, TOTAL - index * PAGE_SIZE) }, (_, i) => card(index * PAGE_SIZE + i));
  return { total: TOTAL, offset: index * PAGE_SIZE, items };
};

type Input = Omit<Parameters<typeof useListWindows>[0], 'query' | 'first'> & { cached?: number[] };

/** Renders the hook once, with the given windows in the cache, and returns what it hands back. */
function run({ cached = [1, 2], ...input }: Input) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  for (const index of cached) qc.setQueryData(postsWindowOptions(DEFAULT_QUERY, index).queryKey, page(index));
  let result: ReturnType<typeof useListWindows> | undefined;
  function Probe() {
    result = useListWindows({ query: DEFAULT_QUERY, first: page(0), ...input });
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  assert.ok(result);
  return { qc, ...result };
}

test('an index is answered from the window it falls in: the first one, or a loaded one in view', () => {
  const { postAt } = run({ stale: false, scrolling: false, range: { first: 150, last: PAGE_SIZE + 20 } });
  assert.equal(postAt(0)?.id, 0);
  assert.equal(postAt(PAGE_SIZE - 1)?.id, PAGE_SIZE - 1);
  assert.equal(postAt(PAGE_SIZE)?.id, PAGE_SIZE);
  assert.equal(postAt(PAGE_SIZE + 20)?.id, PAGE_SIZE + 20);
});

test('only the windows the visible range touches are read, even if others are cached', () => {
  const { postAt } = run({ stale: false, scrolling: false, range: { first: 150, last: PAGE_SIZE + 20 } });
  assert.equal(postAt(2 * PAGE_SIZE), undefined, 'window 2 is cached but nobody is looking at it');
});

test('a grouped list with a collapsed group in view reads the windows of the spans shown, not of the posts between', () => {
  const { postAt } = run({
    stale: false,
    scrolling: false,
    range: [
      { first: 10, last: 20 },
      { first: 2 * PAGE_SIZE + 5, last: 2 * PAGE_SIZE + 9 },
    ],
  });
  assert.equal(postAt(15)?.id, 15);
  assert.equal(postAt(2 * PAGE_SIZE + 6)?.id, 2 * PAGE_SIZE + 6);
  assert.equal(postAt(PAGE_SIZE + 1), undefined, 'window 1 holds only posts of the collapsed group');
});

test('a window that has not arrived is a gap, not an error', () => {
  const { postAt, failedWindows } = run({ cached: [], stale: false, scrolling: false, range: { first: PAGE_SIZE, last: PAGE_SIZE + 5 } });
  assert.equal(postAt(PAGE_SIZE + 1), undefined);
  assert.equal(failedWindows.length, 0);
});

test('while the previous list is shown for a new query, no other window is read', () => {
  const { postAt } = run({ stale: true, scrolling: false, range: { first: 150, last: PAGE_SIZE + 20 } });
  assert.equal(postAt(PAGE_SIZE + 1), undefined);
  assert.equal(postAt(3)?.id, 3, 'the first window is still the one on screen');
});

test('with nothing laid out yet, nothing is wanted', () => {
  const { postAt } = run({ stale: false, scrolling: false, range: null });
  assert.equal(postAt(PAGE_SIZE + 1), undefined);
});

test('a window whose request failed is reported, so the page can offer a retry', () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const { queryKey } = postsWindowOptions(DEFAULT_QUERY, 1);
  // A window that was loaded and whose refetch then failed. (A window that never loaded would refetch on mount,
  // which is not what a server render shows, so the failure is put on one that holds data.)
  qc.setQueryData(queryKey, page(1));
  const query = qc.getQueryCache().find({ queryKey });
  assert.ok(query);
  query.setState({ ...query.state, status: 'error', error: new Error('boom'), fetchStatus: 'idle' });
  let failed = -1;
  function Probe() {
    failed = useListWindows({ query: DEFAULT_QUERY, first: page(0), stale: false, scrolling: false, range: { first: 150, last: 250 } }).failedWindows.length;
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  assert.equal(failed, 1);

  // Outside the range the failed window is not being looked at, so it is not reported.
  failed = -1;
  function Elsewhere() {
    failed = useListWindows({ query: DEFAULT_QUERY, first: page(0), stale: false, scrolling: false, range: { first: 0, last: 50 } }).failedWindows.length;
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Elsewhere)));
  assert.equal(failed, 0);
});
