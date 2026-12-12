import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnection } from '../lib/connection.js';
import { createFakeChrome, createFakeSocketClass, createFakeTimers, flush } from './support/fakes.js';

// When the dashboard closes with 4002 (the pairing code changed) or 4000 (another copy took over), PostShelf Bridge waits
// for the user instead of dialling again. Chrome stops an idle service worker after about 30 s and the alarm starts a
// fresh one, so that wait has to outlive the worker: these tests build a second connection over the same storage, as
// a restarted worker does.

/** What outlives a worker: `chrome.storage.local` (the port and code) and `chrome.storage.session`. */
function browserStorage(code = 'old-code') {
  const { chrome } = createFakeChrome();
  const storage = { values: { port: 4417, code }, get: async () => ({ ...storage.values }) };
  return { storage, session: chrome.storage.session };
}

/** One service worker's connection over that storage, with its own sockets and timers. */
function worker({ storage, session }) {
  const { FakeSocket, instances } = createFakeSocketClass();
  const timers = createFakeTimers();
  const connection = createConnection({
    WebSocketImpl: FakeSocket,
    storage,
    session,
    runner: { run: async () => ({ error: 'failed', message: 'unused' }), peek: async () => ({ tabReady: false, igUserId: null }) },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    version: '0.2.0',
    userAgent: 'UA',
  });
  return { connection, sockets: instances, timers };
}

/** A worker that connected and was then closed by the dashboard with `code`. */
async function closedWith(browser, code) {
  const first = worker(browser);
  first.connection.start();
  await flush();
  first.sockets[0].open();
  await flush();
  first.sockets[0].receive({ type: 'welcome' });
  await flush();
  first.sockets[0].serverClose(code);
  await flush();
  return first;
}

test('after a 4002, a restarted worker stays parked with the paste-the-new-code message', async () => {
  const browser = browserStorage();
  const first = await closedWith(browser, 4002);
  assert.deepEqual(await browser.session.get('bridgePark'), { bridgePark: { parkedCode: 'old-code', reason: 'code_changed' } });

  const restarted = worker(browser);
  restarted.connection.start();
  await flush();
  assert.equal(restarted.sockets.length, 0);
  assert.deepEqual(restarted.timers.delays(), []);
  assert.deepEqual(restarted.connection.state(), {
    status: 'error',
    lastError: "The pairing code changed. Paste the new code from the dashboard's Settings.",
    tabReady: false,
  });
  restarted.connection.start(); // the minute alarm
  await flush();
  assert.equal(restarted.sockets.length, 0);
  assert.equal(first.sockets.length, 1);

  // Pairing a new code changes storage, and the worker restarts its connection.
  browser.storage.values.code = 'new-code';
  restarted.connection.stop();
  restarted.connection.start();
  await flush();
  assert.equal(restarted.sockets.length, 1);
  assert.deepEqual(restarted.sockets[0].protocols, ['ig-bridge.v1', 'new-code']);
  assert.deepEqual(await browser.session.get('bridgePark'), {});
});

test('a new code found by a fresh worker ends an old park', async () => {
  const browser = browserStorage('new-code');
  await browser.session.set({ bridgePark: { parkedCode: 'old-code', reason: 'code_changed' } });
  const fresh = worker(browser);
  fresh.connection.start();
  await flush();
  assert.equal(fresh.sockets.length, 1);
  assert.deepEqual(await browser.session.get('bridgePark'), {});
});

test('after a 4000, a restarted worker stays parked until Pair restarts it, even with the same code', async () => {
  const browser = browserStorage();
  await closedWith(browser, 4000);
  const restarted = worker(browser);
  restarted.connection.start();
  await flush();
  assert.equal(restarted.sockets.length, 0);
  assert.match(restarted.connection.state().lastError, /took over/);

  restarted.connection.stop(); // Pair with the same code restarts the connection
  restarted.connection.start();
  await flush();
  assert.equal(restarted.sockets.length, 1);
  assert.deepEqual(restarted.sockets[0].protocols, ['ig-bridge.v1', 'old-code']);
});

test('Forget ends a park', async () => {
  const browser = browserStorage();
  await closedWith(browser, 4002);
  const restarted = worker(browser);
  restarted.connection.start();
  await flush();
  delete browser.storage.values.code; // Forget
  restarted.connection.stop();
  restarted.connection.start();
  await flush();
  assert.equal(restarted.connection.state().status, 'not_paired');
  assert.deepEqual(await browser.session.get('bridgePark'), {});
});
