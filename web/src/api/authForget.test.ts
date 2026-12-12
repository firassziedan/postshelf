import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { AuthStatus } from '../../../shared/auth.ts';
import { streamHandlers } from '../state/useServerEvents.ts';
import type { Auth } from './auth.ts';
import { forgetCacheOnLock, markCacheForgotten } from './authForget.ts';
import { BAD_PASSWORD, LOCKED, memoryStorage, newTab, off, open, resetAuthHarness, shut, thenStatus } from './authHarness.ts';
import { api } from './client.ts';
import { fakeServer, flush } from './testHarness.ts';

// A browser forgets what it stored for good while the lock was off the first time it sees the lock on (A12d): a tab
// built as main.tsx builds it, against the harness's fake `fetch`, with the browser's `localStorage` in a Map.

afterEach(resetAuthHarness);

const MARK = 'igd.cacheForgotten';
const FORGET = 'POST /api/auth/forget';
const PASSPHRASE = 'my own long passphrase';

/**
 * A tab of `browser` as main.tsx makes it: the lock's client, its cache forgotten as it first sees the lock on, and
 * marked by its own enable or login. A browser here is one origin: its cache and its `localStorage`.
 */
function tabOf(browser: ReturnType<typeof memoryStorage>) {
  const tab = newTab({ browser, cacheCleared: (): void => markCacheForgotten(tab.storage) });
  forgetCacheOnLock(tab.auth, tab.storage);
  return tab;
}

/** A status read of `auth`, which `server` answers with `status`. */
const read = (server: ReturnType<typeof fakeServer>, auth: Auth, status: AuthStatus) => thenStatus(server, auth.refresh(), status);

/** The forgets sent so far, answered or not. */
const forgets = (server: ReturnType<typeof fakeServer>) => server.log().filter((request) => request === FORGET).length;

test('the first status read that says locked sends one forget, in the background, and the mark is kept once it answers', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, shut);
  assert.deepEqual(auth.getSnapshot().status, shut, 'the lock screen shows at once: nothing waits for the forget');
  assert.deepEqual(server.pending(), [FORGET]);
  assert.equal(browser.items.has(MARK), false, 'not before it has answered');
  await read(server, auth, shut); // shown again while it is on its way
  assert.equal(forgets(server), 1, 'no second one meanwhile');

  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(browser.items.has(MARK));
  await read(server, auth, shut);
  await read(server, tabOf(browser).auth, shut); // a new tab of the same browser, or a reload
  assert.equal(forgets(server), 1, 'once for the whole browser');
  assert.deepEqual(server.pending(), []);
});

test('a forget that fails leaves the mark unset, and the next status read sends it again', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(502, {});
  await flush();
  assert.equal(browser.items.has(MARK), false);
  assert.deepEqual(server.pending(), [], 'not retried on its own');
  const unread = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(502, {});
  assert.equal(await unread, 'failed');
  assert.deepEqual(server.pending(), [], 'nor by a read that failed: it said nothing of the lock');

  await read(server, auth, shut);
  assert.deepEqual(server.pending(), [FORGET], 'sent again');
  server.waiting('POST', '/api/auth/forget').respond(500, { error: 'Internal server error', code: 'INTERNAL' });
  await flush();
  assert.equal(browser.items.has(MARK), false);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(browser.items.has(MARK));
  assert.equal(forgets(server), 3);
});

test('a status read that says the lock is off removes the mark: the next one that says it is on sends the forget again', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  await read(server, auth, off);
  assert.equal(browser.items.has(MARK), false, 'thumbnails are stored for good again');
  assert.equal(forgets(server), 1);

  await read(server, auth, shut);
  assert.deepEqual(server.pending(), [FORGET]);
  // Answered only after a read said the lock is off: what is stored from then on is kept for good, so no mark.
  await read(server, auth, off);
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.equal(browser.items.has(MARK), false);
});

test('turning the lock on sends no forget: its answer cleared the cache, and the mark is kept', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, off);
  const enable = auth.enable(PASSPHRASE);
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(204);
  await thenStatus(server, enable, open({ lockAfter: '30m' }));
  assert.equal(forgets(server), 0);
  assert.ok(browser.items.has(MARK));
  await read(server, auth, shut); // the session ended later: its idle time, say
  assert.equal(forgets(server), 0, 'nor when it locks');
});

test('logging in sends no forget either, after one that could not get through: its answer cleared the cache', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(502, {});
  await flush();
  const login = auth.login(PASSPHRASE);
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(server, login, open());
  assert.equal(forgets(server), 1, 'only the one that failed');
  assert.ok(browser.items.has(MARK));
  await read(server, auth, shut);
  assert.equal(forgets(server), 1, 'nor when it locks again');
  assert.deepEqual(server.pending(), []);
});

test('a refused login or enable marks nothing: only an answer that cleared the cache does', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(502, {});
  await flush();
  const wrong = auth.login(PASSPHRASE);
  await flush();
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(wrong, { code: 'BAD_PASSWORD' });
  assert.equal(browser.items.has(MARK), false, 'a wrong password cleared nothing');
  await read(server, auth, shut);
  assert.deepEqual(server.pending(), [FORGET], 'so the next locked read still sends the forget');

  const other = memoryStorage();
  const tab = tabOf(other).auth;
  await read(server, tab, off);
  const short = tab.enable('too short');
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(400, { error: 'Use at least 15 characters.', code: 'TOO_SHORT' });
  await assert.rejects(short, { code: 'TOO_SHORT' });
  assert.equal(other.items.has(MARK), false, 'a refused enable cleared nothing either');
});

test('an open page with the lock on and no mark sends it too, and the purge as the page locks never gives it up', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth } = tabOf(browser);
  await read(server, auth, open()); // a session from before this version, say
  assert.deepEqual(server.pending(), [FORGET]);
  const labels = api.get('/api/labels');
  await flush();
  server.waiting('GET', '/api/labels').respond(401, LOCKED);
  await assert.rejects(labels);
  await flush();
  assert.deepEqual(auth.getSnapshot().status, shut, 'locked, and purged');
  assert.deepEqual(server.pending(), [FORGET], 'still on its way, and no second one');
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(browser.items.has(MARK));
});

test('a session made at another port of this host marks nothing here: the page sends its own forget (A8)', async () => {
  const server = fakeServer();
  // http://localhost:4317 and the dev server's http://localhost:5173: each origin has its own cache and storage, and
  // Clear-Site-Data clears only its own, but the session cookie ignores the port.
  const here = memoryStorage();
  const there = memoryStorage();
  const { auth } = tabOf(here);
  await read(server, auth, off);
  const enable = tabOf(there).auth.enable(PASSPHRASE);
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(204);
  await thenStatus(server, enable, open({ lockAfter: '30m' }));
  assert.ok(there.items.has(MARK), 'its answer cleared the cache there');
  assert.equal(forgets(server), 0);

  await read(server, auth, open({ lockAfter: '30m' })); // shown again here, with the cookie set there
  assert.deepEqual(server.pending(), [FORGET], 'nothing cleared the cache here');
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(here.items.has(MARK));
  auth.lock(); // its idle time ran out
  await flush();
  assert.equal(forgets(server), 1);
});

test('nor does a login made at another port, after a forget here that failed: the page sends it again', async () => {
  const server = fakeServer();
  const here = memoryStorage();
  const there = memoryStorage();
  const { auth } = tabOf(here);
  await read(server, auth, shut);
  server.waiting('POST', '/api/auth/forget').respond(502, {});
  await flush();
  const login = tabOf(there).auth.login(PASSPHRASE);
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(server, login, open());
  assert.ok(there.items.has(MARK));

  await read(server, auth, open()); // opened here by the session made there
  assert.deepEqual(server.pending(), [FORGET], 'sent again: nothing cleared the cache here');
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(here.items.has(MARK));
  assert.equal(forgets(server), 2);
});

test('a stream that opens again reads the status: a lock turned off and on again elsewhere sends the forget here', async () => {
  const server = fakeServer();
  const browser = memoryStorage();
  const { auth, qc } = tabOf(browser);
  await read(server, auth, open());
  server.waiting('POST', '/api/auth/forget').respond(204);
  await flush();
  assert.ok(browser.items.has(MARK));
  // Another browser turns the lock off, which ends this page's stream (A13): the browser opens it again by itself.
  streamHandlers(qc, auth).onReopen();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, off);
  await flush();
  assert.equal(browser.items.has(MARK), false, 'thumbnails are stored for good here again');
  // It turns the lock on again: this page's next request is refused.
  const labels = api.get('/api/labels');
  await flush();
  server.waiting('GET', '/api/labels').respond(401, LOCKED);
  await assert.rejects(labels);
  await flush();
  assert.deepEqual(auth.getSnapshot().status, shut);
  assert.deepEqual(server.pending(), [FORGET]);
  assert.equal(forgets(server), 2);
});

test('a browser whose storage is blocked locks and opens as before, and sends the forget at each read that says the lock is on', async () => {
  const server = fakeServer();
  const { auth } = newTab();
  forgetCacheOnLock(auth, () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
  const heard: (AuthStatus | null)[] = [];
  auth.subscribe(() => heard.push(auth.getSnapshot().status));
  const statuses = [shut, off, shut, open(), shut];
  for (const status of statuses) {
    await read(server, auth, status);
    while (server.pending().length > 0) server.waiting('POST', '/api/auth/forget').respond(204);
    await flush();
  }
  assert.deepEqual(heard, statuses, 'every listener after it hears every status');
  assert.equal(forgets(server), 4, 'no mark can be kept, so none is taken as kept');
});
