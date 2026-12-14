import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { connect as connectTcp } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { bindAccount, checkPairing, getBoundAccount, getPairedOrigin, getPairingCode, regeneratePairingCode } from '../src/bridge/pairing.ts';
import { BRIDGE_PROTOCOL, CLOSE_UNPAIRED } from '../src/bridge/protocol.ts';
import { isBridgePath } from '../src/http/security.ts';
import { buildTestApp, createTestDb, lockLibrary, seedLibrary, serveTestApp, tempDir } from './helpers.ts';
import { connectFakeExtension, FAKE_EXTENSION_ORIGIN } from './support/fakeExtension.ts';
import type { RefusedError } from './support/fakeExtension.ts';

const EXT = FAKE_EXTENSION_ORIGIN;
const OTHER_EXT = `chrome-extension://${'b'.repeat(32)}`;
const NOT_PAIRED = { error: 'Bridge not paired', code: 'FORBIDDEN' };
const REAL_IO = { timeout: 10_000 };
const PAGE = { status: 200, finalUrl: '', redirected: false, contentType: 'application/json', body: '{}' };

type Upgrade = { status: number; body: string; headers: IncomingHttpHeaders; protocol?: string; socket?: WebSocket };

/** Tries the WebSocket handshake and reports how the server answered, without ever saying hello. */
function tryUpgrade(
  port: number,
  opts: { path?: string; protocols?: string[]; origin?: string; host?: string; headers?: Record<string, string> },
): Promise<Upgrade> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${opts.path ?? '/api/bridge'}`, opts.protocols ?? [], {
      origin: opts.origin,
      headers: { ...opts.headers, ...(opts.host === undefined ? {} : { host: opts.host }) },
    });
    socket.on('error', () => {}); // the refusal itself; the answer is reported below
    socket.on('unexpected-response', (req, res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        req.destroy();
      });
    });
    socket.on('upgrade', (res) => {
      socket.once('open', () => resolve({ status: 101, body: '', headers: res.headers, protocol: socket.protocol, socket }));
    });
  });
}

test('isBridgePath is true exactly for the bridge socket and its check', () => {
  for (const url of ['/api/bridge', '/api/bridge/check', '/api/bridge?x=1', '/api/bridge/check?'])
    assert.equal(isBridgePath(url), true, url);
  for (const url of ['/api/bridge/', '/api/bridges', '/api/bridgecheck', '/api/bridge/check/x', '/api/bridge/other', '/api', '/bridge', '/API/bridge', ''])
    assert.equal(isBridgePath(url), false, url);
});

test('pairing: the code first, then an extension origin, pinned at the first success; a new code forgets it', () => {
  const db = createTestDb();
  assert.equal(checkPairing(db, 'anything', EXT), 'bad_token'); // no code made yet
  const code = getPairingCode(db);
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(getPairingCode(db), code);
  for (const token of ['', code.slice(1), `${code}x`, 'A'.repeat(22)])
    assert.equal(checkPairing(db, token, EXT), 'bad_token', token);
  for (const origin of [
    'https://evil.example',
    'http://127.0.0.1:4317',
    'null',
    '',
    `chrome-extension://${'a'.repeat(31)}`,
    `chrome-extension://${'a'.repeat(33)}`,
    `chrome-extension://${'q'.repeat(32)}`,
    `chrome-extension://${'A'.repeat(32)}`,
    `${EXT}/`,
    `moz-extension://${'a'.repeat(32)}`,
  ])
    assert.equal(checkPairing(db, code, origin), 'bad_origin', origin);
  assert.equal(getPairedOrigin(db), null); // refusals pin nothing
  assert.equal(checkPairing(db, code, EXT), 'ok');
  assert.equal(getPairedOrigin(db), EXT);
  assert.equal(checkPairing(db, code, OTHER_EXT), 'other_extension');
  assert.equal(checkPairing(db, code, EXT), 'ok');

  const next = regeneratePairingCode(db);
  assert.match(next, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(next, code);
  assert.equal(getPairingCode(db), next);
  assert.equal(getPairedOrigin(db), null);
  assert.equal(checkPairing(db, code, EXT), 'bad_token');
  assert.equal(checkPairing(db, next, OTHER_EXT), 'ok');

  assert.equal(getBoundAccount(db), null);
  bindAccount(db, '111');
  assert.equal(getBoundAccount(db), '111');
  regeneratePairingCode(db);
  assert.equal(getBoundAccount(db), '111'); // the library stays linked to its account
});

test("/api/bridge/check needs the code, and an Origin it carries must be the paired extension's; the Host check still applies", async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const code = getPairingCode(db);
  const check = (headers: Record<string, string>, url = '/api/bridge/check') =>
    app.inject({ url, headers: { host: '127.0.0.1:4317', ...headers } });

  const ok = await check({ origin: EXT, 'x-bridge-token': code });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { ok: true, app: 'postshelf' });
  assert.ok(!ok.body.includes(code));
  assert.equal(ok.headers['x-frame-options'], 'DENY');
  // The extension's requests are cross-site to the dashboard: on this path the code stands in for that check.
  assert.equal((await check({ origin: EXT, 'x-bridge-token': code, 'sec-fetch-site': 'cross-site' })).statusCode, 200);
  assert.equal((await check({ origin: EXT, 'x-bridge-token': code }, '/api/bridge/check?from=popup')).statusCode, 200);

  const refused: Record<string, string>[] = [
    { origin: EXT },
    { origin: EXT, 'x-bridge-token': 'wrong' },
    { origin: EXT, 'sec-websocket-protocol': `${BRIDGE_PROTOCOL}, ${code}` },
    { origin: 'https://evil.example', 'x-bridge-token': code },
    { origin: 'http://127.0.0.1:4317', 'x-bridge-token': code, 'x-requested-by': 'postshelf' },
    { origin: OTHER_EXT, 'x-bridge-token': code }, // after EXT paired above
  ];
  for (const headers of refused) {
    const res = await check(headers);
    assert.equal(res.statusCode, 403, JSON.stringify(headers));
    assert.deepEqual(res.json(), NOT_PAIRED);
    assert.ok(!res.body.includes(code));
  }
  assert.equal((await check({ origin: EXT }, '/api/bridge/check?x-bridge-token=1')).statusCode, 403);
  assert.equal((await check({ origin: EXT }, '/api/bridge/%63heck')).statusCode, 403);

  const badHost = await app.inject({ url: '/api/bridge/check', headers: { host: 'evil.com', origin: EXT, 'x-bridge-token': code } });
  assert.equal(badHost.statusCode, 403);
  assert.deepEqual(badHost.json(), { error: 'Unexpected Host header', code: 'FORBIDDEN' });
});

test('the check also works without an Origin header, as Chrome sends it from the extension, and pins nothing', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const code = getPairingCode(db);
  const check = (headers: Record<string, string>) =>
    app.inject({ url: '/api/bridge/check', headers: { host: '127.0.0.1:4317', ...headers } });
  const status = async (headers: Record<string, string>) => (await check(headers)).statusCode;

  const ok = await check({ 'x-bridge-token': code });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { ok: true, app: 'postshelf' });
  assert.equal(await status({ 'x-bridge-token': code, 'sec-fetch-site': 'cross-site' }), 200);
  assert.equal(getPairedOrigin(db), null, 'a check without an Origin pins nothing');

  // Without an Origin the code alone decides; with one, it must still be an extension's, and the paired one.
  const wrong: Record<string, string>[] = [{}, { 'x-bridge-token': 'wrong' }, { 'x-bridge-token': '' }, { 'x-bridge-token': code.slice(1) }];
  for (const headers of wrong) {
    const res = await check(headers);
    assert.equal(res.statusCode, 403, JSON.stringify(headers));
    assert.deepEqual(res.json(), NOT_PAIRED);
  }
  for (const origin of ['https://evil.example', 'http://127.0.0.1:4317', 'null'])
    assert.equal(await status({ origin, 'x-bridge-token': code }), 403, origin);
  assert.equal(getPairedOrigin(db), null);

  // Once an extension has paired, its checks without an Origin still pass, and another extension is still refused.
  assert.equal(await status({ origin: EXT, 'x-bridge-token': code }), 200);
  assert.equal(getPairedOrigin(db), EXT);
  assert.equal(await status({ 'x-bridge-token': code }), 200);
  assert.equal(await status({ origin: OTHER_EXT, 'x-bridge-token': code }), 403);
  assert.equal(getPairedOrigin(db), EXT);

  // A new code: the old one is refused without an Origin too.
  const next = regeneratePairingCode(db);
  assert.equal(await status({ 'x-bridge-token': code }), 403);
  assert.equal(await status({ 'x-bridge-token': next }), 200);
  assert.equal(getPairedOrigin(db), null);
});

test('every other API path keeps the Phase 1 guard: the bridge code opens nothing else', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  seedLibrary(db);
  const code = getPairingCode(db);
  assert.equal(checkPairing(db, code, EXT), 'ok');
  const host = { host: '127.0.0.1:4317' };
  const bridgeLike = { ...host, origin: EXT, 'x-bridge-token': code, 'sec-websocket-protocol': `${BRIDGE_PROTOCOL}, ${code}` };
  const answer = async (method: 'GET' | 'POST', url: string, headers: Record<string, string>) =>
    (await app.inject({ method, url, headers })).json() as { error: string };

  for (const url of ['/api/posts', '/api/health', '/api/instagram/pairing', '/api/instagram/status', '/api/events'])
    assert.deepEqual(await answer('GET', url, { ...bridgeLike, 'sec-fetch-site': 'cross-site' }), {
      error: 'Cross-site request',
      code: 'FORBIDDEN',
    });
  assert.equal((await answer('POST', '/api/instagram/pause', bridgeLike)).error, 'Missing x-requested-by header');
  assert.equal(
    (await answer('POST', '/api/labels', { ...bridgeLike, 'x-requested-by': 'postshelf' })).error,
    'Origin not allowed',
  );
  // The dashboard itself is unaffected.
  assert.equal((await app.inject({ url: '/api/instagram/pairing', headers: host })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/posts', headers: { ...host, 'sec-fetch-site': 'same-origin' } })).statusCode, 200);
});

test('the cross-site refusal and the write rules also cover percent-encoded spellings of /api paths', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  seedLibrary(db);
  getPairingCode(db);
  const host = { host: '127.0.0.1:4317' };
  const crossSite = { ...host, 'sec-fetch-site': 'cross-site' };
  // The router decodes these to /api/posts, /api/instagram/pairing, /api/health, /api/posts/ids and /api/events.
  for (const url of ['/%61pi/posts', '/%61pi/instagram/pairing', '/%61%70%69/health', '/api/%70osts/ids', '/%61pi/event%73']) {
    const res = await app.inject({ url, headers: crossSite });
    assert.equal(res.statusCode, 403, url);
    assert.deepEqual(res.json(), { error: 'Cross-site request', code: 'FORBIDDEN' }, url);
  }
  // From the dashboard itself, an encoded spelling is routed as Fastify always did (it must not break).
  const sameOrigin = await app.inject({ url: '/%61pi/posts', headers: { ...host, 'sec-fetch-site': 'same-origin' } });
  assert.notEqual(sameOrigin.statusCode, 500);
  assert.equal(sameOrigin.statusCode, 200);

  // Writes: the custom header, the Origin allow-list and the cross-site refusal hold for encoded paths too.
  const label = { name: 'Funny', color: '#3b82f6' };
  const write = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/%61pi/labels', headers, payload: label });
  assert.equal((await write(host)).json().error, 'Missing x-requested-by header');
  assert.equal((await write({ ...host, 'x-requested-by': 'postshelf', origin: 'https://evil.example' })).json().error, 'Origin not allowed');
  assert.equal((await write({ ...crossSite, 'x-requested-by': 'postshelf' })).json().error, 'Cross-site request');
  assert.equal((await app.inject({ url: '/api/labels', headers: host })).json().length, 2, 'no label was made (the seed has 2)');
});

test('the WebSocket upgrade is refused with 403 unless the code and the extension origin are right', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t);
  const code = getPairingCode(ctx.db);
  const { port } = ctx;
  const attempts: { name: string; path?: string; protocols?: string[]; origin?: string; host?: string }[] = [
    { name: 'wrong code', protocols: [BRIDGE_PROTOCOL, 'wrong'], origin: EXT },
    { name: 'a website, with the right code', protocols: [BRIDGE_PROTOCOL, code], origin: 'https://evil.example' },
    { name: 'the dashboard origin', protocols: [BRIDGE_PROTOCOL, code], origin: `http://127.0.0.1:${port}` },
    { name: 'no origin', protocols: [BRIDGE_PROTOCOL, code] },
    { name: 'no code', protocols: [BRIDGE_PROTOCOL], origin: EXT },
    { name: 'no protocols', origin: EXT },
    { name: 'code first', protocols: [code, BRIDGE_PROTOCOL], origin: EXT },
    { name: 'a third value', protocols: [BRIDGE_PROTOCOL, code, 'x'], origin: EXT },
    { name: 'with a query', path: '/api/bridge?pair=1', protocols: [BRIDGE_PROTOCOL, 'wrong'], origin: EXT },
    { name: 'percent-encoded path', path: '/api/%62ridge', protocols: [BRIDGE_PROTOCOL, 'wrong'], origin: EXT },
    { name: 'bad Host', protocols: [BRIDGE_PROTOCOL, code], origin: EXT, host: `evil.com:${port}` },
  ];
  for (const { name, ...opts } of attempts) {
    const res = await tryUpgrade(port, opts);
    assert.equal(res.status, 403, name);
    assert.equal(res.socket, undefined, name);
    assert.deepEqual(JSON.parse(res.body), opts.host ? { error: 'Unexpected Host header', code: 'FORBIDDEN' } : NOT_PAIRED, name);
    assert.ok(!res.body.includes(code) && !JSON.stringify(res.headers).includes(code), name);
  }
  assert.equal(ctx.instagram.hub.state().connected, false);
  assert.equal(ctx.instagram.hub.state().paired, false);

  // The right code from an extension upgrades, and the server picks the protocol, never echoing the code.
  const ok = await tryUpgrade(port, { protocols: [BRIDGE_PROTOCOL, code], origin: EXT });
  assert.equal(ok.status, 101);
  assert.equal(ok.protocol, BRIDGE_PROTOCOL);
  assert.equal(ok.headers['sec-websocket-protocol'], BRIDGE_PROTOCOL);
  assert.equal(ctx.app.websocketServer.options.maxPayload, 16 * 1024 * 1024);
  ok.socket?.terminate();
  // Paired now: another extension with the same code is refused, as are fake extensions of a refused origin.
  const other = await tryUpgrade(port, { protocols: [BRIDGE_PROTOCOL, code], origin: OTHER_EXT });
  assert.equal(other.status, 403);
  await assert.rejects(
    connectFakeExtension({ port, token: code, origin: OTHER_EXT, respond: () => PAGE }),
    (err: RefusedError) => err.status === 403,
  );
  assert.equal(ctx.instagram.hub.state().connected, false);
});

test('a refused upgrade gets its 403 and then the server closes the socket', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t);
  const socket = connectTcp(ctx.port, '127.0.0.1');
  let answer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => (answer += chunk));
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.write(
    [
      'GET /api/bridge HTTP/1.1',
      `Host: 127.0.0.1:${ctx.port}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      `Sec-WebSocket-Protocol: ${BRIDGE_PROTOCOL}, wrong`,
      `Origin: ${EXT}`,
      '',
      '',
    ].join('\r\n'),
  );
  // The server hangs up by itself; the client never does (except to end a test that would otherwise hang).
  const giveUp = new Promise<string>((resolve) => setTimeout(resolve, 2000, 'still open').unref());
  const outcome = await Promise.race([closed.then(() => 'closed'), giveUp]);
  socket.destroy();
  assert.equal(outcome, 'closed', 'the server keeps a refused socket open');
  assert.match(answer, /^HTTP\/1\.1 403 /);
  assert.ok(!answer.includes('101 Switching Protocols'));
});

const STRAY_UPGRADE = { error: 'WebSocket not served here', code: 'FORBIDDEN' };

/** A temp folder holding a built web app, so that the static files and the app shell are served too. */
function webBuild(): string {
  const webDistDir = tempDir();
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(webDistDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  return webDistDir;
}

for (const locked of [false, true])
  test(`a WebSocket handshake on any path but the bridge socket is refused before the upgrade (lock ${locked ? 'on' : 'off'})`, REAL_IO, async (t) => {
    const ctx = await serveTestApp(t, { config: { webDistDir: webBuild() } });
    if (locked) await lockLibrary(ctx.db);
    const code = getPairingCode(ctx.db);
    let upgraded = 0;
    ctx.app.websocketServer.on('connection', () => upgraded++);
    // Every kind of path: the app shell, a static file, a client-side route, API routes with and without the lock's
    // guard, a missing one, an encoded one, the bridge's own check (with the right code, which passes its guard), and
    // the bridge socket's path in other spellings the router does not send to it.
    const attempts: { path: string; headers?: Record<string, string> }[] = [
      { path: '/' },
      { path: '/index.html' },
      { path: '/favicon.svg' },
      { path: '/folders/3' },
      { path: '/assets/missing.js' },
      { path: '/api/health' },
      { path: '/api/auth/status' },
      { path: '/api/posts' },
      { path: '/api/nothing-here' },
      { path: '/%61pi/health' },
      { path: '/api/bridge/check', headers: { 'x-bridge-token': code } },
      { path: '/api/bridge/check?x=1', headers: { 'x-bridge-token': code } },
      { path: '/api/bridge/' },
      { path: '/api/bridge/x' },
      { path: '/api/bridges' },
    ];
    for (const { path, headers } of attempts) {
      const res = await tryUpgrade(ctx.port, { path, protocols: [BRIDGE_PROTOCOL, code], origin: EXT, headers });
      assert.equal(res.status, 403, path);
      assert.equal(res.socket, undefined, path);
      assert.deepEqual(JSON.parse(res.body), STRAY_UPGRADE, path);
    }
    // A web page's own handshake (its origin, no protocols) gets the same answer, on a path that exists or not.
    for (const path of ['/', '/api/posts', '/nope'])
      assert.deepEqual(JSON.parse((await tryUpgrade(ctx.port, { path, origin: `http://127.0.0.1:${ctx.port}` })).body), STRAY_UPGRADE, path);
    // The Host check still comes first.
    const badHost = await tryUpgrade(ctx.port, { path: '/', host: `evil.com:${ctx.port}` });
    assert.deepEqual(JSON.parse(badHost.body), { error: 'Unexpected Host header', code: 'FORBIDDEN' });
    assert.equal(upgraded, 0, 'no socket was upgraded');

    // The bridge socket itself still upgrades with the right code, lock or no lock.
    const ok = await tryUpgrade(ctx.port, { protocols: [BRIDGE_PROTOCOL, code], origin: EXT });
    assert.equal(ok.status, 101);
    ok.socket?.terminate();
    assert.equal(upgraded, 1);
  });

test('a refused stray handshake gets its answer and then the server closes the socket', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t, { config: { webDistDir: webBuild() } });
  let upgraded = 0;
  ctx.app.websocketServer.on('connection', () => upgraded++);
  // A path the router cannot decode is answered before every hook, by Fastify's own 400 (`answerUnroutable`), and
  // that socket must be closed too: before, it stayed open until the server stopped, and kept close() waiting.
  const answers: [string, number][] = [['/', 403], ['/api/health', 403], ['/%ZZ', 400], ['/api/%E0', 400], ['/api/posts/%E0', 400]];
  for (const [path, status] of answers) {
    const socket = connectTcp(ctx.port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (answer += chunk));
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${ctx.port}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        '',
        '',
      ].join('\r\n'),
    );
    const giveUp = new Promise<string>((resolve) => setTimeout(resolve, 2000, 'still open').unref());
    const outcome = await Promise.race([closed.then(() => 'closed'), giveUp]);
    socket.destroy();
    assert.equal(outcome, 'closed', `${path}: the server keeps a refused socket open`);
    assert.match(answer, new RegExp(`^HTTP/1\\.1 ${status} `), path);
    assert.ok(!answer.includes('101 Switching Protocols'), path);
  }
  assert.equal(upgraded, 0);
});

test('a handshake pipelined behind an answer still on its way is dropped, and the server closes the socket', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t, { config: { webDistDir: webBuild() } });
  let upgraded = 0;
  ctx.app.websocketServer.on('connection', () => upgraded++);
  const host = `Host: 127.0.0.1:${ctx.port}`;
  const handshake = (path: string) =>
    [`GET ${path} HTTP/1.1`, host, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', '', ''].join('\r\n');
  // Each path in turn, in one write behind a plain request: the plugin cannot take the socket while that answer is
  // still being written, and before, it left the socket open until the server stopped.
  for (const path of ['/', '/%ZZ', '/api/bridge']) {
    const socket = connectTcp(ctx.port, '127.0.0.1');
    socket.on('error', () => {});
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (answer += chunk));
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    socket.write(['GET /api/health HTTP/1.1', host, '', ''].join('\r\n') + handshake(path));
    const giveUp = new Promise<string>((resolve) => setTimeout(resolve, 2000, 'still open').unref());
    const outcome = await Promise.race([closed.then(() => 'closed'), giveUp]);
    socket.destroy();
    assert.equal(outcome, 'closed', `${path}: the server keeps the socket open`);
    assert.ok(!answer.includes('101 Switching Protocols'), path);
  }
  assert.equal(upgraded, 0);
});

test('a plain request to a path the router cannot decode keeps the default 400 of Fastify, the same for every path', async (t) => {
  const { app, db } = await buildTestApp({ config: { webDistDir: webBuild() } });
  t.after(() => app.close());
  for (const locked of [false, true]) {
    if (locked) await lockLibrary(db);
    for (const url of ['/%ZZ', '/api/%E0', '/api/posts/%E0']) {
      const res = await app.inject({ url, headers: { host: '127.0.0.1:4317' } });
      assert.equal(res.statusCode, 400, url);
      assert.deepEqual(res.json(), {
        error: 'Bad Request',
        code: 'FST_ERR_BAD_URL',
        message: `'${url}' is not a valid url component`,
        statusCode: 400,
      }, url);
    }
  }
});

test('a new pairing code closes the open socket and the old code is refused', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t);
  const old = getPairingCode(ctx.db);
  const fake = await connectFakeExtension({ port: ctx.port, token: old, respond: () => PAGE });
  assert.equal(ctx.instagram.hub.state().connected, true);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/instagram/pairing/regenerate',
    headers: { host: `127.0.0.1:${ctx.port}`, 'x-requested-by': 'postshelf' },
  });
  assert.equal(res.statusCode, 200);
  const { code } = res.json() as { code: string };
  assert.notEqual(code, old);
  assert.equal(await fake.closed, CLOSE_UNPAIRED);
  assert.equal(ctx.instagram.hub.state().connected, false);
  assert.equal(ctx.instagram.hub.state().paired, false);
  await assert.rejects(
    connectFakeExtension({ port: ctx.port, token: old, respond: () => PAGE }),
    (err: RefusedError) => err.status === 403,
  );
  // The new code pairs again, from any extension: the old origin was forgotten.
  const again = await connectFakeExtension({ port: ctx.port, token: code, origin: OTHER_EXT, respond: () => PAGE });
  assert.equal(ctx.instagram.hub.state().connected, true);
  await again.close();
});
