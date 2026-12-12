import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { BAD_PASSWORD, LOCKED, memoryStorage, off, open, resetAuthHarness, shut, started, thenStatus, unreachable } from './authHarness.ts';
import { api } from './client.ts';
import { instagramKeys, useRegeneratePairing } from './instagram.ts';
import { queryKeys } from './keys.ts';
import { fakeServer, flush } from './testHarness.ts';

// What a lock leaves behind: nothing. Answers that come after it are dropped (A14d), a locked answer counts however
// late (A14e), a veil that cannot be lifted locks (A14f), and the purge reaches the resource timings (A12c).

afterEach(resetAuthHarness);

type Tab = Awaited<ReturnType<typeof started>> & { browser: ReturnType<typeof memoryStorage> };

/** Regenerate in the PostShelf Bridge card, sent through its own hook on `qc`: its answer goes into the cache. */
function regenerate(qc: QueryClient): void {
  let hook: ReturnType<typeof useRegeneratePairing> | undefined;
  function Probe() {
    hook = useRegeneratePairing();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  hook?.mutate();
}

/** The ways a page locks while one of its requests is on its way. */
const LOCKS: [string, (tab: Tab) => Promise<void>][] = [
  [
    'a LOCKED answer elsewhere',
    async ({ server }) => {
      const other = api.get('/api/counts');
      await flush();
      server.waiting('GET', '/api/counts').respond(401, LOCKED);
      await assert.rejects(other, { code: 'LOCKED' });
      await flush();
    },
  ],
  [
    'Lock now here',
    async ({ server, auth }) => {
      const lockNow = auth.lockNow();
      await flush();
      server.waiting('POST', '/api/auth/logout').respond(204);
      await lockNow;
    },
  ],
  [
    "another tab's Lock now",
    async ({ browser }) => {
      browser.tab().storage().setItem('igd.logoutOwed', String(Date.now()));
      await flush();
    },
  ],
];

test('a request on its way as the page locks is given up: its answer, however late, writes nothing and raises no toast', async () => {
  for (const [how, lock] of LOCKS) {
    const browser = memoryStorage();
    const tab = await started(open(), { browser });
    regenerate(tab.qc);
    await flush();
    const late = tab.server.waiting('POST', '/api/instagram/pairing/regenerate');
    await lock({ ...tab, browser });
    assert.equal(tab.auth.getSnapshot().status?.unlocked, false, `${how}: locked`);
    late.respond(200, { code: '482 913' });
    await flush();
    assert.equal(tab.qc.getQueryData(instagramKeys.pairing), undefined, `${how}: the pairing code is not put back`);
    assert.ok(tab.forgotten(), `${how}: nothing in the cache at all`);
    assert.deepEqual(tab.shown(), [], `${how}: and no toast says it failed`);
  }
});

test("the lock's own requests are not given up: a logout on its way as the page locks again still says how it went", async () => {
  const browser = memoryStorage();
  const { server, auth } = await started(open(), { browser });
  const lockNow = auth.lockNow();
  await flush();
  // Another tab's Lock now, while this one's logout is on its way: this page locks, and purges, again.
  browser.tab().storage().setItem('igd.logoutOwed', String(Date.now() + 1));
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await lockNow;
  assert.ok(browser.items.has('igd.logoutOwed'), 'a logout that did not get through settles nothing');
  assert.equal(auth.getSnapshot().logoutOwed, true);
});

test('what was written in the cache while the page was locked is gone once it opens again', async () => {
  const { server, qc, auth, forgotten } = await started(shut);
  // Written after the locked answer (started fills the cache): a late answer, say, that nothing gave up.
  qc.setQueryData(instagramKeys.pairing, { code: '482 913' });
  qc.getMutationCache().build(qc, { mutationKey: ['late'] });
  assert.equal(forgotten(), false);
  const login = auth.login('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(server, login, open());
  assert.equal(auth.getSnapshot().status?.unlocked, true);
  assert.ok(forgotten(), 'the app mounts on an empty cache');

  // Open to open: nothing is forgotten.
  qc.setQueryData(queryKeys.counts, { total: 1 });
  await thenStatus(server, auth.refresh(), open({ lockAfter: '30d' }));
  assert.ok(qc.getQueryData(queryKeys.counts));
});

test('opening with no login (Try again, the server back) empties the cache too, before anything hears that it opened', async () => {
  const { qc, auth, forgotten } = await started();
  auth.veil();
  unreachable();
  assert.equal(await auth.refresh(), 'failed'); // locked under the veil (A14f), the session still live on the server
  qc.setQueryData(instagramKeys.pairing, { code: '482 913' });
  qc.getMutationCache().build(qc, { mutationKey: ['late'] });
  const emptyAsItOpened: boolean[] = [];
  auth.subscribe(() => {
    if (auth.getSnapshot().status?.unlocked === true && emptyAsItOpened.length === 0) emptyAsItOpened.push(forgotten());
  });
  await thenStatus(fakeServer(), auth.refresh(), open());
  assert.deepEqual(emptyAsItOpened, [true], 'what the app hears as it opens (whenOpen, eachOpen) finds the cache empty');
});

test('the purge clears the resource timings, so a locked page keeps no list of the addresses it loaded', async () => {
  const timings = performance as unknown as { clearResourceTimings?: () => void };
  let cleared = 0;
  timings.clearResourceTimings = () => (cleared += 1);
  try {
    const { auth, forgotten } = await started();
    assert.equal(cleared, 0);
    auth.lock();
    assert.equal(cleared, 1);
    timings.clearResourceTimings = undefined; // a browser without them
    auth.lock();
    assert.ok(forgotten(), 'the purge still runs');
  } finally {
    delete timings.clearResourceTimings;
  }
});

/**
 * The browser's list of the addresses the page loaded (`performance.getEntriesByType('resource')`) as the Resource
 * Timing spec keeps it, in place of the real one's methods until `restore`. `loaded` is a load that finished (a
 * thumbnail's `<img>`): the list keeps its entry while it has room, and without room the browser drops it once its
 * `resourcetimingbufferfull` event has found no listener making room. `listed` is also what an observer registered
 * with `buffered: true` is given.
 */
function resourceTimings() {
  const perf = performance as unknown as Record<string, unknown>;
  let entries: string[] = [];
  let room = 250;
  /** Every size the page gave the list. */
  const sizes: number[] = [];
  perf.clearResourceTimings = () => void (entries = []);
  perf.setResourceTimingBufferSize = (size: number) => {
    sizes.push(size);
    room = size;
  };
  return {
    loaded: (path: string) => void (entries.length < room && entries.push(path)),
    listed: () => [...entries],
    sizes,
    restore() {
      delete perf.clearResourceTimings;
      delete perf.setResourceTimingBufferSize;
    },
  };
}

test('while the page is locked out the browser keeps no resource timings: a thumbnail that loads after the lock leaves no address (A12c)', async () => {
  for (const [how, lock] of LOCKS) {
    const timings = resourceTimings();
    try {
      const browser = memoryStorage();
      const tab = await started(open(), { browser });
      timings.loaded('/api/posts/1/thumb?v=1');
      await lock({ ...tab, browser });
      assert.deepEqual(timings.listed(), [], `${how}: emptied as it locked`);
      timings.loaded('/api/posts/2/thumb?v=1'); // an <img> still loading at the lock: not a fetch, so not given up
      assert.deepEqual(timings.listed(), [], `${how}: not kept, nor given to an observer registered now with buffered: true`);
      assert.deepEqual(timings.sizes, [0], how);
    } finally {
      timings.restore();
    }
  }

  const timings = resourceTimings();
  try {
    const { server, auth } = await started(shut); // a page that loads locked out
    timings.loaded('/api/posts/1/thumb?v=1');
    assert.deepEqual(timings.listed(), []);
    const login = auth.login('my own long passphrase');
    await flush();
    server.waiting('POST', '/api/auth/login').respond(204);
    await thenStatus(server, login, open());
    timings.loaded('/api/posts/2/thumb?v=1');
    assert.deepEqual(timings.listed(), ['/api/posts/2/thumb?v=1'], 'open, the browser keeps them as before');
    assert.deepEqual(timings.sizes, [0, 250], "none while locked out, then the browser's own 250 again");
  } finally {
    timings.restore();
  }
});

test("with the lock off, or while the page stays open, the browser's resource timings are left alone", async () => {
  const timings = resourceTimings();
  try {
    for (const status of [off, open()]) {
      const { server, auth } = await started(status);
      await thenStatus(server, auth.refresh(), status);
      auth.veil();
      await thenStatus(server, auth.refresh(), status);
      timings.loaded(`/api/posts/${status.enabled ? 2 : 1}/thumb?v=1`);
    }
    assert.deepEqual(timings.listed(), ['/api/posts/1/thumb?v=1', '/api/posts/2/thumb?v=1']);
    assert.deepEqual(timings.sizes, []);
  } finally {
    timings.restore();
  }
});

test('a locked answer purges even when a veil or a newer read made it out of date; what shows comes from the latest read', async () => {
  const { server, auth, forgotten, forgets } = await started();
  const before = auth.refresh();
  await flush();
  auth.veil();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await before, 'stale');
  assert.ok(forgotten(), 'nothing of the library is kept');
  assert.equal(forgets(), 1);
  assert.deepEqual(auth.getSnapshot(), { status: open(), veiled: true, error: null, logoutOwed: false }, 'still veiled');
  await thenStatus(server, auth.refresh(), shut);
  assert.deepEqual(auth.getSnapshot().status, shut, 'the read as the page shows decides');

  const again = await started();
  const older = again.auth.refresh();
  const newer = again.auth.refresh();
  await flush();
  again.server.waiting('GET', '/api/auth/status', 1).respond(200, open());
  assert.equal(await newer, 'read');
  again.server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await older, 'stale');
  assert.ok(again.forgotten(), 'purged');
  assert.equal(again.auth.getSnapshot().status?.unlocked, true, 'and the newer read still says what shows');
});

test('a locked answer out of date, to a read sent while this tab changes its password, is still held', async () => {
  const { server, auth, forgets, forgotten } = await started();
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  const older = auth.refresh();
  const newer = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status', 1).respond(200, open());
  assert.equal(await newer, 'read');
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await older, 'stale');
  assert.deepEqual([auth.getSnapshot().status?.unlocked, forgets()], [true, 0], 'held: the page neither locks nor forgets');
  // The change is refused, so its cookie never explains that answer: the lock it held is decided at once.
  server.waiting('POST', '/api/auth/change').respond(401, BAD_PASSWORD);
  await flush();
  assert.deepEqual(server.pending(), ['GET /api/auth/status'], 'a read, as for any lock held');
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await assert.rejects(change, { code: 'BAD_PASSWORD' });
  assert.equal(auth.getSnapshot().status?.unlocked, false);
  assert.ok(forgotten());
});

test('a locked answer out of date, to a read sent while a change that was then refused was on its way, still purges', async () => {
  const { server, auth, forgotten } = await started();
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  const early = auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/change').respond(401, BAD_PASSWORD);
  await assert.rejects(change, { code: 'BAD_PASSWORD' });
  assert.deepEqual(server.pending(), ['GET /api/auth/status'], 'no read after the refusal: nothing was held');
  auth.veil();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await early, 'stale');
  assert.ok(forgotten(), 'no cookie of a change explains that answer: nothing of the library waits behind the veil');
});

test('under the veil, a status read that fails locks the page; once the server answers open, it opens with no password', async () => {
  const { auth, forgotten } = await started();
  auth.veil();
  unreachable();
  assert.equal(await auth.refresh(), 'failed');
  assert.ok(forgotten(), 'nothing of the library waits behind a veil that cannot be lifted');
  assert.deepEqual(auth.getSnapshot(), {
    status: shut,
    veiled: false,
    error: 'Cannot reach the dashboard server. Is it running?',
    logoutOwed: false,
  });

  // Try again, the server back: the session was never ended.
  const server = fakeServer();
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual(auth.getSnapshot(), { status: open(), veiled: false, error: null, logoutOwed: false });
  assert.deepEqual(server.log(), ['GET /api/auth/status'], 'no password was asked for, and no logout sent');
});

test('not veiled, a status read that fails keeps the page as it is, with the error', async () => {
  const { server, qc, auth } = await started();
  const read = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(502, {});
  assert.equal(await read, 'failed');
  assert.deepEqual(auth.getSnapshot(), {
    status: open(),
    veiled: false,
    error: 'Cannot reach the dashboard server. Is it running?',
    logoutOwed: false,
  });
  assert.ok(qc.getQueryData(queryKeys.counts), 'nothing forgotten');
});
