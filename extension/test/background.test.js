import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeChrome, createFakeSocketClass, EXTENSION_ID, flush, stubGlobal } from './support/fakes.js';

const POPUP = { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/popup.html` };
let loads = 0;

/**
 * Loads a fresh copy of the service worker over a fake Chrome (with `stored` in `storage.local`), a fake WebSocket
 * class and a `fetch` that answers the pairing check with `check` (status and body), or fails when it is 'refused'.
 */
async function loadWorker(t, { stored = {}, check = { status: 200, body: { ok: true, app: 'postshelf' } } } = {}) {
  const fake = createFakeChrome();
  await fake.chrome.storage.local.set(stored);
  const { FakeSocket, instances } = createFakeSocketClass();
  const checks = [];
  const worker = { ...fake, sockets: instances, checks, check };
  stubGlobal(t, 'chrome', fake.chrome);
  stubGlobal(t, 'WebSocket', FakeSocket);
  stubGlobal(t, 'fetch', async (url, init) => {
    checks.push({ url, init });
    if (worker.check === 'refused') throw new TypeError('Failed to fetch');
    return { status: worker.check.status, json: async () => worker.check.body };
  });
  await import(`../background.js?load=${++loads}`);
  await flush();
  return worker;
}

/** Sends a message the way the popup does and waits for the asynchronous reply. */
function ask(chrome, message, sender = POPUP) {
  return new Promise((resolve) => {
    const kept = chrome.runtime.onMessage.dispatch(message, sender, resolve);
    assert.deepEqual(kept, [true]);
  });
}

test('the worker registers its listeners at once and keeps a one-minute alarm', async (t) => {
  const { chrome, calls, sockets } = await loadWorker(t);
  for (const event of [chrome.runtime.onInstalled, chrome.runtime.onStartup, chrome.alarms.onAlarm, chrome.storage.onChanged, chrome.runtime.onMessage])
    assert.equal(event.listeners.size, 1);
  assert.deepEqual(calls.alarms, [['ig-bridge-keepalive', { periodInMinutes: 1 }]]);
  chrome.runtime.onInstalled.dispatch({ reason: 'install' });
  chrome.runtime.onStartup.dispatch();
  await flush();
  assert.equal(calls.alarms.length, 1); // the alarm is there already
  assert.equal(sockets.length, 0); // not paired yet
});

test('with a stored code it connects at once, and the alarm, install and startup never open a second socket', async (t) => {
  const { chrome, sockets } = await loadWorker(t, { stored: { port: 4417, code: 'code-1' } });
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:4417/api/bridge');
  assert.deepEqual(sockets[0].protocols, ['ig-bridge.v1', 'code-1']);
  chrome.alarms.onAlarm.dispatch({ name: 'ig-bridge-keepalive' });
  chrome.runtime.onStartup.dispatch();
  chrome.runtime.onInstalled.dispatch({ reason: 'update' });
  await flush();
  assert.equal(sockets.length, 1);
  sockets[0].open();
  await flush();
  assert.deepEqual(sockets[0].sent[0], {
    type: 'hello',
    version: '0.2.0',
    igUserId: null,
    userAgent: navigator.userAgent,
    tabReady: false,
  });
});

test('a new code or port in storage reconnects with it', async (t) => {
  const { chrome, sockets } = await loadWorker(t, { stored: { port: 4417, code: 'code-1' } });
  await chrome.storage.local.set({ code: 'code-2' });
  await flush();
  assert.equal(sockets[0].closedWith.code, 1000);
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].protocols, ['ig-bridge.v1', 'code-2']);
  await chrome.storage.session.set({ igTabId: 5 }); // other keys and areas change nothing
  await flush();
  assert.equal(sockets.length, 2);
});

test('the popup reads the state of a worker that is not paired', async (t) => {
  const { chrome } = await loadWorker(t);
  assert.deepEqual(await ask(chrome, { type: 'getState', refresh: true }), {
    status: 'not_paired',
    lastError: null,
    tabReady: false,
    port: 4317,
    paired: false,
  });
});

test('the popup reads the state of a paired worker without ever getting the code back', async (t) => {
  const { chrome } = await loadWorker(t, { stored: { port: 4417, code: 'code-1' } });
  const state = await ask(chrome, { type: 'getState', refresh: true });
  assert.deepEqual(state, { status: 'connecting', lastError: null, tabReady: false, port: 4417, paired: true });
  assert.equal(JSON.stringify(state).includes('code-1'), false);
});

test('Pair checks the code with the dashboard first, then stores it and connects', async (t) => {
  const worker = await loadWorker(t);
  const { chrome, sockets, checks } = worker;
  assert.deepEqual(await ask(chrome, { type: 'pair', port: '4417', code: '  code-1 ' }), { outcome: 'ok', message: 'Paired' });
  assert.equal(checks[0].url, 'http://127.0.0.1:4417/api/bridge/check');
  assert.deepEqual(checks[0].init.headers, { 'x-bridge-token': 'code-1' });
  assert.deepEqual(await chrome.storage.local.get(['port', 'code']), { port: 4417, code: 'code-1' });
  await flush();
  assert.equal(sockets.length, 1);

  // The same code again (after a 4002, say) still restarts the connection, though storage does not change.
  assert.equal((await ask(chrome, { type: 'pair', port: 4417, code: 'code-1' })).outcome, 'ok');
  await flush();
  assert.equal(sockets.length, 2);

  worker.check = { status: 403, body: { error: 'Forbidden' } };
  assert.deepEqual(await ask(chrome, { type: 'pair', port: 4417, code: 'wrong' }), {
    outcome: 'bad_code',
    message: "That code isn't right — copy it again from the dashboard's Settings.",
  });
  worker.check = 'refused';
  assert.deepEqual(await ask(chrome, { type: 'pair', port: 4400, code: 'code-9' }), {
    outcome: 'not_running',
    message: "The dashboard isn't running on port 4400.",
  });
  assert.deepEqual(await chrome.storage.local.get(['port', 'code']), { port: 4417, code: 'code-1' });
});

test('Pair refuses a bad port or an empty code without asking anyone', async (t) => {
  const { chrome, checks } = await loadWorker(t);
  for (const message of [
    { type: 'pair', port: 'abc', code: 'c' },
    { type: 'pair', port: 0, code: 'c' },
    { type: 'pair', port: 70000, code: 'c' },
    { type: 'pair', port: 4317.5, code: 'c' },
    { type: 'pair', port: 4317, code: '   ' },
    { type: 'pair', port: 4317 },
  ]) {
    const answer = await ask(chrome, message);
    assert.equal(answer.outcome, 'invalid', JSON.stringify(message));
    assert.equal(typeof answer.message, 'string');
  }
  assert.equal(checks.length, 0);
});

test('Forget removes the code and closes the connection', async (t) => {
  const { chrome, sockets } = await loadWorker(t, { stored: { port: 4417, code: 'code-1' } });
  assert.deepEqual(await ask(chrome, { type: 'forget' }), { ok: true });
  await flush();
  assert.deepEqual(await chrome.storage.local.get(['port', 'code']), { port: 4417 });
  assert.equal(sockets[0].closedWith.code, 1000);
  assert.equal(sockets.length, 1);
  assert.equal((await ask(chrome, { type: 'getState' })).status, 'not_paired');
});

test('messages from anywhere but its own pages, or of unknown types, get no answer', async (t) => {
  const { chrome } = await loadWorker(t);
  let answered = false;
  const reply = () => (answered = true);
  assert.deepEqual(chrome.runtime.onMessage.dispatch({ type: 'getState' }, { id: 'someone-else', url: 'chrome-extension://x/' }, reply), [false]);
  assert.deepEqual(chrome.runtime.onMessage.dispatch({ type: 'getState' }, { id: EXTENSION_ID, url: 'https://www.instagram.com/' }, reply), [false]);
  assert.deepEqual(chrome.runtime.onMessage.dispatch({ type: 'run', path: '/api/v1/feed/saved/posts/' }, POPUP, reply), [false]);
  assert.deepEqual(chrome.runtime.onMessage.dispatch(null, POPUP, reply), [false]);
  await flush();
  assert.equal(answered, false);
});

test('a worker started again after a 4002 stays parked, and pairing a new code connects', async (t) => {
  const worker = await loadWorker(t, { stored: { port: 4417, code: 'code-1' } });
  const { chrome, sockets } = worker;
  sockets[0].open();
  await flush();
  sockets[0].receive({ type: 'welcome' });
  await flush();
  sockets[0].serverClose(4002);
  await flush();

  // Chrome stops the idle worker; the alarm starts a fresh one over the same storage.
  const events = [chrome.runtime.onInstalled, chrome.runtime.onStartup, chrome.runtime.onMessage, chrome.alarms.onAlarm];
  for (const event of [...events, chrome.storage.onChanged, chrome.tabs.onUpdated, chrome.tabs.onRemoved]) event.listeners.clear();
  await import(`../background.js?load=${++loads}`);
  chrome.alarms.onAlarm.dispatch({ name: 'ig-bridge-keepalive' });
  await flush();
  assert.equal(sockets.length, 1);
  const state = await ask(chrome, { type: 'getState' });
  assert.equal(state.lastError, "The pairing code changed. Paste the new code from the dashboard's Settings.");

  assert.equal((await ask(chrome, { type: 'pair', port: 4417, code: 'code-2' })).outcome, 'ok');
  await flush();
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets[1].protocols, ['ig-bridge.v1', 'code-2']);
});
