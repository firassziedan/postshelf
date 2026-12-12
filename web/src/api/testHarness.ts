import assert from 'node:assert/strict';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { PostCard, PostDetail } from '../../../shared/types.ts';
import { detailOf } from './testFixtures.ts';
import { postIdsOptions, postOptions, postsWindowOptions, useSetPostFolder, useSetPostLabel, useUpdatePost } from './hooks.ts';
import type { PostsPage } from './hooks.ts';

// The posts are made in testFixtures.ts; the tests that use this harness take them from here too.
export { card, detailOf, flush } from './testFixtures.ts';

// The real hooks, a real QueryClient and a fake server behind `fetch`: every request waits until the test
// answers it, so the order in which overlapping requests finish is the test's to choose.

type Pending = {
  method: string;
  path: string;
  /** The JSON body sent, parsed (undefined without one). */
  body: unknown;
  settled: boolean;
  respond: (status: number, body?: unknown) => void;
};

const realFetch = globalThis.fetch;
const clients: QueryClient[] = [];

/** Puts the real `fetch` back and empties the clients `setup` made; call it from `afterEach`. */
export function resetHarness(): void {
  globalThis.fetch = realFetch;
  for (const qc of clients.splice(0)) qc.clear();
}

export function fakeServer() {
  const requests: Pending[] = [];
  globalThis.fetch = ((path: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      // A real fetch rejects when its signal aborts; an answer that comes later is ignored.
      init.signal?.addEventListener('abort', () => {
        request.settled = true;
        reject(init.signal?.reason);
      });
      const request: Pending = {
        method: init.method ?? 'GET',
        path,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        settled: false,
        respond: (status, body = {}) => {
          request.settled = true;
          resolve(status === 204 ? new Response(null, { status }) : Response.json(body, { status }));
        },
      };
      requests.push(request);
    })) as typeof fetch;
  return {
    /** Every request made so far, as "METHOD path". */
    log: () => requests.map((r) => `${r.method} ${r.path}`),
    /** The bodies sent with every request to `path` (a prefix) by `method`, answered or not, oldest first. */
    bodies: (method: string, path: string) => requests.filter((r) => r.method === method && r.path.startsWith(path)).map((r) => r.body),
    /** The requests still waiting for an answer (neither answered nor cancelled), as "METHOD path", oldest first. */
    pending: () => requests.filter((r) => !r.settled).map((r) => `${r.method} ${r.path}`),
    /** The `nth` oldest request to `path` (a prefix) that is still waiting for an answer (not answered, not cancelled). */
    waiting(method: string, path: string, nth = 0): Pending {
      const found = requests.filter((r) => !r.settled && r.method === method && r.path.startsWith(path))[nth];
      assert.ok(found, `no waiting ${method} ${path}; requests: ${requests.map((r) => `${r.method} ${r.path}`)}`);
      return found;
    },
  };
}

/**
 * A client holding one loaded list (its snapshot and its first window) and, for each post, its open
 * detail, plus the real mutation hooks.
 */
export function setup(cards: PostCard[], details: Partial<PostDetail>[] = []) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  clients.push(qc);
  qc.setQueryData(postIdsOptions(DEFAULT_QUERY).queryKey, { ids: cards.map((c) => c.id) });
  const list = postsWindowOptions(DEFAULT_QUERY, 0);
  qc.setQueryData(list.queryKey, { total: cards.length, offset: 0, items: cards } satisfies PostsPage);
  cards.forEach((c, i) => qc.setQueryData(postOptions(c.shortcode).queryKey, detailOf(c, details[i])));

  const hooks = {} as {
    update: ReturnType<typeof useUpdatePost>;
    label: ReturnType<typeof useSetPostLabel>;
    folder: ReturnType<typeof useSetPostFolder>;
  };
  function Probe() {
    hooks.update = useUpdatePost();
    hooks.label = useSetPostLabel();
    hooks.folder = useSetPostFolder();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));

  return {
    qc,
    hooks,
    cards: () => qc.getQueryData<PostsPage>(list.queryKey)?.items ?? [],
    detail: (shortcode: string) => qc.getQueryData<PostDetail>(postOptions(shortcode).queryKey),
  };
}

export const failure = { error: 'The server said no', code: 'INTERNAL' };
