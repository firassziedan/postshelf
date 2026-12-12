import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPairing, createConnection, PAIRING_HINT, pairingMessage, statusLine } from '../lib/connection.js';
import { createFakeSocketClass, createFakeTimers, deferred, flush } from './support/fakes.js';

const PATH = '/api/v1/feed/saved/posts/?count=50';
const RESPONSE = { status: 200, finalUrl: `https://www.instagram.com${PATH}`, redirected: false, contentType: 'application/json', body: '{}' };
const JOB_ID = 'e3b0c442-98fc-1c14-9afb-f4c8996fb924';

/**
 * A connection over a fake socket class, fake timers, a storage holding `stored` and a runner that answers `run`
 * (a response by default) and peeks `seen`.
 */
function setup({ stored = { port: 4417, code: 'pairing-code_1' }, seen = { tabReady: true, igUserId: '4242' }, run } = {}) {
  const { FakeSocket, instances } = createFakeSocketClass();
  const timers = createFakeTimers();
  const runner = {
    seen,
    runs: [],
    async run(path) {
      this.runs.push(path);
      return run ? run(path) : { response: RESPONSE, igUserId: '4242' };
    },
    async peek() {
      return { ...this.seen };
    },
    async peekUserId() {
      return this.seen.igUserId;
    },
  };
  const storage = { values: { ...stored }, get: async () => ({ ...storage.values }) };
  const connection = createConnection({
    WebSocketImpl: FakeSocket,
    storage,
    runner,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    version: '0.2.0',
    userAgent: 'Mozilla/5.0 (Macintosh) Chrome/141.0.0.0',
  });
  return { connection, sockets: instances, timers, runner, storage };
}

/** Starts, opens the socket and welcomes it: the connection is up. */
async function connected(options) {
  const ctx = setup(options);
  ctx.connection.start();
  await flush();
  ctx.sockets[0].open();
  await flush();
  ctx.sockets[0].receive({ type: 'welcome' });
  await flush();
  return { ...ctx, socket: ctx.sockets[0] };
}

const results = (socket) => socket.sent.filter((message) => message.type === 'result');

test('it opens the bridge socket with the protocol and the code, and says hello', async () => {
  const { connection, sockets } = setup();
  connection.start();
  await flush();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:4417/api/bridge');
  assert.deepEqual(sockets[0].protocols, ['ig-bridge.v1', 'pairing-code_1']);
  assert.equal(connection.state().status, 'connecting');
  sockets[0].open();
  await flush();
  assert.deepEqual(sockets[0].sent, [
    { type: 'hello', version: '0.2.0', igUserId: '4242', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/141.0.0.0', tabReady: true },
  ]);
  sockets[0].receive({ type: 'welcome' });
  await flush();
  assert.deepEqual(connection.state(), { status: 'connected', lastError: null, tabReady: true });
});

test('the port is 4317 unless one is stored, and with no tab the hello says so', async () => {
  const { connection, sockets } = setup({ stored: { code: 'c' }, seen: { tabReady: false, igUserId: null } });
  connection.start();
  await flush();
  assert.equal(sockets[0].url, 'ws://127.0.0.1:4317/api/bridge');
  sockets[0].open();
  await flush();
  assert.deepEqual(sockets[0].sent[0], { type: 'hello', version: '0.2.0', igUserId: null, userAgent: 'Mozilla/5.0 (Macintosh) Chrome/141.0.0.0', tabReady: false });
});

test('with no code it is not paired and opens no socket', async () => {
  const { connection, sockets, timers } = setup({ stored: { port: 4417 } });
  connection.start();
  await flush();
  assert.equal(sockets.length, 0);
  assert.deepEqual(timers.delays(), []);
  assert.deepEqual(connection.state(), { status: 'not_paired', lastError: null, tabReady: false });
});

test('a job gets exactly one result, with its id', async () => {
  const { socket, runner } = await connected();
  socket.receive({ type: 'job', id: JOB_ID, path: PATH });
  await flush();
  assert.deepEqual(runner.runs, [PATH]);
  assert.deepEqual(results(socket), [{ type: 'result', id: JOB_ID, response: RESPONSE, igUserId: '4242' }]);
  // The same id again is never run twice.
  socket.receive({ type: 'job', id: JOB_ID, path: PATH });
  await flush();
  assert.deepEqual(runner.runs, [PATH]);
  assert.equal(results(socket).length, 1);
});

test('a bridge failure is answered with its kind and message', async () => {
  const { socket, connection } = await connected({ run: () => ({ error: 'no_tab', message: 'No Instagram tab could be opened.' }) });
  socket.receive({ type: 'job', id: 'j-1', path: PATH });
  await flush();
  assert.deepEqual(results(socket), [{ type: 'result', id: 'j-1', error: 'no_tab', message: 'No Instagram tab could be opened.' }]);
  assert.equal(connection.state().tabReady, false);
});

test('a runner that throws answers failed', async () => {
  const { socket } = await connected({
    run: () => {
      throw new Error('boom');
    },
  });
  socket.receive({ type: 'job', id: 'j-1', path: PATH });
  await flush();
  const [result] = results(socket);
  assert.deepEqual(Object.keys(result), ['type', 'id', 'error', 'message']);
  assert.equal(result.error, 'failed');
});

test('a job with a disallowed path is answered failed without the runner running', async () => {
  const { socket, runner } = await connected();
  for (const [id, path] of [
    ['w', '/api/v1/web/save/1/'],
    ['x', 'https://evil.com/api/v1/feed/saved/posts/'],
    ['y', '/api/v1/feed/saved/posts/../../x'],
  ]) {
    socket.receive({ type: 'job', id, path });
    await flush();
  }
  assert.deepEqual(runner.runs, []);
  const answers = results(socket);
  assert.deepEqual(
    answers.map(({ id, error }) => [id, error]),
    [
      ['w', 'failed'],
      ['x', 'failed'],
      ['y', 'failed'],
    ],
  );
  for (const answer of answers) assert.match(answer.message, /only runs/);
});

test('a result carries exactly the fields the server reads, within its limits', async () => {
  const { socket } = await connected({
    run: () => ({
      response: { ...RESPONSE, finalUrl: 'u'.repeat(9000), contentType: 't'.repeat(600), headers: { a: 'b' } },
      igUserId: '4242',
      cookie: 'sessionid=1',
    }),
  });
  socket.receive({ type: 'job', id: 'j-1', path: PATH });
  await flush();
  const [result] = results(socket);
  assert.deepEqual(Object.keys(result), ['type', 'id', 'response', 'igUserId']);
  assert.deepEqual(Object.keys(result.response), ['status', 'finalUrl', 'redirected', 'contentType', 'body']);
  assert.equal(result.response.finalUrl.length, 8192);
  assert.equal(result.response.contentType.length, 512);

  const long = await connected({ run: () => ({ error: 'failed', message: 'm'.repeat(3000) }) });
  long.socket.receive({ type: 'job', id: 'j-2', path: PATH });
  await flush();
  assert.equal(results(long.socket)[0].message.length, 2000);
});

test('a result whose socket has gone is dropped', async () => {
  const pending = deferred();
  const { socket, sockets } = await connected({ run: () => pending.promise });
  socket.receive({ type: 'job', id: 'j-1', path: PATH });
  await flush();
  socket.serverClose(1006);
  pending.resolve({ response: RESPONSE, igUserId: '4242' });
  await flush();
  assert.deepEqual(results(socket), []);
  assert.equal(sockets.length, 1); // the reconnect waits for its timer
});

test('the reconnect backoff goes 2, 4, 8 … 60, 60 s, and a welcome resets it', async () => {
  const { connection, sockets, timers } = setup();
  connection.start();
  await flush();
  const delays = [];
  for (let attempt = 0; attempt < 7; attempt++) {
    sockets.at(-1).serverClose(1006);
    await flush();
    assert.equal(connection.state().status, 'error');
    assert.match(connection.state().lastError, /port 4417/);
    const [delay] = timers.delays();
    delays.push(delay);
    timers.fire(delay);
    await flush();
  }
  assert.deepEqual(delays, [2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  assert.equal(sockets.length, 8);

  sockets.at(-1).open();
  await flush();
  sockets.at(-1).receive({ type: 'welcome' });
  await flush();
  sockets.at(-1).serverClose(1006);
  await flush();
  assert.deepEqual(timers.delays(), [2000]);
});

test('it pings every 20 s and answers the server ping with pong', async () => {
  const { socket, timers } = await connected();
  assert.deepEqual(timers.delays(), [20000]);
  timers.fire(20000);
  assert.deepEqual(socket.sent.at(-1), { type: 'ping' });
  assert.deepEqual(timers.delays(), [20000]);
  socket.receive({ type: 'ping' });
  await flush();
  assert.deepEqual(socket.sent.at(-1), { type: 'pong' });
  socket.receive({ type: 'pong' });
  socket.receiveBinary(new ArrayBuffer(3)); // binary frames are not part of the protocol: ignored
  socket.receive('{"type":"job"}');
  await flush();
  assert.deepEqual(socket.sent.at(-1), { type: 'pong' });
});

test('a server silent for 60 s is dropped and dialled again', async () => {
  const { socket, sockets, timers, connection } = await connected();
  timers.fire(20000); // heard the welcome before this tick
  timers.fire(20000);
  timers.fire(20000);
  assert.equal(socket.readyState, 1);
  timers.fire(20000); // three ticks without a word
  await flush();
  assert.equal(socket.readyState, 3);
  assert.equal(connection.state().status, 'error');
  assert.deepEqual(timers.delays(), [2000]);
  timers.fire(2000);
  await flush();
  assert.equal(sockets.length, 2);
});

test('a tab that became ready is reported with a status message, once', async () => {
  const { socket, runner, connection } = await connected({ seen: { tabReady: false, igUserId: null } });
  assert.equal(connection.state().tabReady, false);
  runner.seen = { tabReady: true, igUserId: '4242' };
  socket.receive({ type: 'ping' });
  await flush();
  assert.deepEqual(
    socket.sent.filter((message) => message.type === 'status'),
    [{ type: 'status', igUserId: '4242', tabReady: true }],
  );
  assert.equal(connection.state().tabReady, true);
  socket.receive({ type: 'ping' });
  await connection.refresh();
  await flush();
  assert.equal(socket.sent.filter((message) => message.type === 'status').length, 1);
});

test('close 4002 (the code changed) says so and waits for a new code', async () => {
  const { socket, sockets, connection, timers } = await connected();
  socket.serverClose(4002);
  await flush();
  assert.equal(connection.state().status, 'error');
  assert.match(connection.state().lastError, /pairing code changed/);
  assert.deepEqual(timers.delays(), []);
  connection.start(); // the minute alarm does not bring it back
  await flush();
  assert.equal(sockets.length, 1);
  connection.stop(); // a new code restarts it
  connection.start();
  await flush();
  assert.equal(sockets.length, 2);
});

test('close 4000 (replaced) does not fight back on its own', async () => {
  const { socket, sockets, connection, timers } = await connected();
  socket.serverClose(4000);
  await flush();
  assert.match(connection.state().lastError, /took over/);
  assert.deepEqual(timers.delays(), []);
  connection.start();
  await flush();
  assert.equal(sockets.length, 1);
});

test('close 4001 (no hello in time) dials again with the backoff', async () => {
  const { connection, sockets, timers } = setup();
  connection.start();
  await flush();
  sockets[0].serverClose(4001);
  await flush();
  assert.deepEqual(timers.delays(), [2000]);
  assert.equal(connection.state().status, 'error');
});

test('start is idempotent and stop closes the socket and clears every timer', async () => {
  const { socket, sockets, timers, connection } = await connected();
  connection.start();
  connection.start();
  await flush();
  assert.equal(sockets.length, 1);
  connection.stop();
  assert.deepEqual(socket.closedWith, { code: 1000, reason: 'PostShelf Bridge stopped' });
  assert.deepEqual(timers.delays(), []);
  assert.notEqual(connection.state().status, 'connected');
});

test('a stop while the code is being read opens nothing', async () => {
  const { connection, sockets, storage } = setup();
  const gate = deferred();
  storage.get = async () => {
    await gate.promise;
    return { port: 4417, code: 'c' };
  };
  connection.start();
  connection.stop();
  gate.resolve();
  await flush();
  assert.equal(sockets.length, 0);
});

/** A `fetch` that records its call and answers `status` with a JSON `body`, or fails like a closed port. */
function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (answer === 'refused') throw new TypeError('Failed to fetch');
    const { status, body } = answer;
    return { status, ok: status >= 200 && status < 300, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) };
  };
  return { fetchImpl, calls };
}

test('the pairing check asks the dashboard with the code in x-bridge-token, and nothing that needs a preflight', async () => {
  const { fetchImpl, calls } = fakeFetch({ status: 200, body: { ok: true, app: 'postshelf' } });
  assert.equal(await checkPairing({ fetchImpl, port: 4417, code: 'pairing-code_1' }), 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:4417/api/bridge/check');
  const { init } = calls[0];
  assert.deepEqual(init.headers, { 'x-bridge-token': 'pairing-code_1' });
  assert.equal(init.method ?? 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.mode, undefined);
});

test('the pairing check tells a wrong code, a stopped dashboard and another program apart', async () => {
  const outcome = (answer) => checkPairing({ fetchImpl: fakeFetch(answer).fetchImpl, port: 4417, code: 'c' });
  assert.equal(await outcome({ status: 403, body: { error: 'Forbidden' } }), 'bad_code');
  assert.equal(await outcome('refused'), 'not_running');
  assert.equal(await outcome({ status: 200, body: { ok: true, app: 'something-else' } }), 'not_dashboard');
  assert.equal(await outcome({ status: 200, body: '<html>' }), 'not_dashboard');
  assert.equal(await outcome({ status: 404, body: {} }), 'not_dashboard');
});

test('the popup words for each pairing outcome and connection state', () => {
  assert.equal(pairingMessage('ok', 4317), 'Paired');
  assert.equal(pairingMessage('bad_code', 4317), "That code isn't right — copy it again from the dashboard's Settings.");
  assert.equal(pairingMessage('not_running', 4417), "The dashboard isn't running on port 4417.");
  assert.match(pairingMessage('not_dashboard', 4417), /port 4417/);
  assert.match(PAIRING_HINT, /another folder/);
  assert.match(PAIRING_HINT, /New code/);

  assert.deepEqual(statusLine({ status: 'connected', lastError: null, tabReady: true }), { text: 'Connected · Instagram tab ready', detail: '' });
  assert.equal(statusLine({ status: 'connected', lastError: null, tabReady: false }).text, 'Connected · No Instagram tab open');
  assert.equal(statusLine({ status: 'error', lastError: 'Something.', tabReady: false }).text, 'Not connected');
  assert.equal(statusLine({ status: 'error', lastError: 'Something.', tabReady: false }).detail, 'Something.');
  assert.equal(statusLine({ status: 'not_paired', lastError: null, tabReady: false }).text, 'Not connected');
  assert.match(statusLine({ status: 'not_paired', lastError: null, tabReady: false }).detail, /Settings/);
  assert.equal(statusLine({ status: 'connecting', lastError: null, tabReady: false }).text, 'Connecting…');
});
