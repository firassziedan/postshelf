import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { insertParsedPost } from '../src/import/importer.ts';
import type { NetworkInfo } from '../src/lan.ts';
import { buildTestApp, freePort, LOCK_PASSWORD, lockLibrary, makeParsedPost, openSession, seedLibrary } from './helpers.ts';
import { iface, lanApp, LOCKED, LOOPBACK_HOST, MAC_IP, ON_MAC, PHONE, PORT, request, standIn } from './support/lan.ts';
import type { Req } from './support/lan.ts';

// Turning the lock on shuts the network out completely (L13 of the phone-access plan): while it is on, a session counts
// only from this computer, and when every session ends, so does every open connection from the network.

const NEW_PASSWORD = 'a quiet lighthouse keeper';
const SHUT_OUT = { enabled: true, unlocked: false };

/** Through the dev server's proxy on this computer: Host is the API's own, and the proxy names the browser and its Host. */
const viaDevServer = (browser: string): Omit<Req, 'url'> => ({
  host: LOOPBACK_HOST,
  from: '::1',
  headers: { 'x-forwarded-for': browser, 'x-forwarded-host': 'localhost:5173' },
});

test("with the lock on, a session counts only from this computer: its browser's own cookie opens nothing from the network", async (t) => {
  const { app, db } = await lanApp(t);
  seedLibrary(db);
  const { cookie } = await lockLibrary(db);
  const withCookie = (req: Omit<Req, 'url'>, url: string, method: Req['method'] = 'GET') =>
    request(app, { ...req, url, method, headers: { ...req.headers, cookie } });
  // The phone, at this computer's Wi-Fi address and its .local name; this computer's own browser at its Wi-Fi address, which is
  // not loopback; and a phone through a proxy on this computer, which names it.
  const network: Omit<Req, 'url'>[] = [
    {},
    { from: `::ffff:${PHONE}` },
    { host: `test-mac.local:${PORT}` },
    { from: MAC_IP },
    { from: `::ffff:${MAC_IP}` },
    viaDevServer(PHONE),
  ];
  for (const req of network) {
    const what = JSON.stringify(req);
    for (const url of ['/api/posts', '/api/labels', '/api/instagram/status']) {
      const res = await withCookie(req, url);
      assert.equal(res.statusCode, 401, `${url} ${what}`);
      assert.deepEqual(res.json(), LOCKED, `${url} ${what}`);
      assert.equal(res.headers['cache-control'], 'no-store', `${url} ${what}`);
    }
    // Lock now and the activity ping do nothing from there either: the session stays (it opens the library below).
    for (const url of ['/api/auth/logout', '/api/auth/activity']) {
      const res = await withCookie(req, url, 'POST');
      assert.equal(res.statusCode, 401, `${url} ${what}`);
      assert.deepEqual(res.json(), LOCKED, `${url} ${what}`);
    }
    // The status says the page is locked out, and nothing of the lock's settings, as for no session.
    assert.deepEqual((await withCookie(req, '/api/auth/status')).json(), SHUT_OUT, what);
  }

  // From this computer the same cookie opens the library: by loopback, and through the dev server's proxy.
  const onMac: Omit<Req, 'url'>[] = [
    ON_MAC,
    { host: `localhost:${PORT}`, from: '::1' },
    { host: LOOPBACK_HOST, from: '::ffff:127.0.0.1' },
    viaDevServer('::1'),
    viaDevServer('127.0.0.1'),
  ];
  for (const req of onMac) {
    const res = await withCookie(req, '/api/posts');
    assert.equal(res.statusCode, 200, JSON.stringify(req));
    assert.equal(res.json().items.length > 0, true, JSON.stringify(req));
    assert.equal((await withCookie(req, '/api/auth/status')).json().unlocked, true, JSON.stringify(req));
  }

  // With the lock off nothing changes: the network reads the library as this computer does, with a cookie or without.
  const off = await lanApp(t);
  seedLibrary(off.db);
  const stale = openSession(off.db).cookie;
  for (const headers of [{}, { cookie: stale }] as Record<string, string>[]) {
    const res = await request(off.app, { url: '/api/posts', headers });
    assert.equal(res.statusCode, 200, JSON.stringify(headers));
    assert.equal(res.json().items.length > 0, true);
  }
});

test("with phone access off, this computer's browser keeps its session, by loopback and through the dev server's proxy", async (t) => {
  const { app, db } = await lanApp(t, { lan: false });
  seedLibrary(db);
  const { cookie } = await lockLibrary(db);
  const posts = (req: Omit<Req, 'url'>) => request(app, { ...req, url: '/api/posts', headers: { ...req.headers, cookie } });
  for (const req of [ON_MAC, viaDevServer('::1'), viaDevServer('127.0.0.1')]) assert.equal((await posts(req)).statusCode, 200);
  // A phone through `vite --host`, which the proxy names, is not this computer (L4): its session does not count either.
  const res = await posts(viaDevServer(PHONE));
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.json(), LOCKED);
});

/**
 * Remote addresses of connections that phone access serves (L9): from the network (and from 127.0.0.2, which is
 * loopback but not this computer's browser, L4), and this computer's own.
 */
const FROM_NETWORK = [PHONE, `::ffff:${PHONE}`, MAC_IP, 'fe80::99%en0', '2001:db8:1::99', '127.0.0.2'];
const FROM_THIS_MAC = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

/** The Set-Cookie a change answered with, as the `cookie` header that carries it. */
const cookieOf = (setCookie: string | string[] | undefined) => String(setCookie).split(';')[0];

test("when every session ends, so does every open connection from the network; this computer's stay, and a closed one is forgotten", async (t) => {
  const { app } = await lanApp(t);
  const connect = (from: string) => {
    const socket = standIn(t, from);
    app.server.emit('connection', socket);
    return socket;
  };
  /** Opens connections from the network and from this computer, runs `change` from this computer, and says which were destroyed. */
  const across = async (change: Omit<Req, 'host' | 'from'>) => {
    const network = FROM_NETWORK.map(connect);
    const mac = FROM_THIS_MAC.map(connect);
    assert.equal([...network, ...mac].some((socket) => socket.destroyed), false, 'served');
    const res = await request(app, { ...ON_MAC, ...change });
    assert.equal(res.statusCode, 204, `${change.url}: ${res.body}`);
    const destroyed = { network: network.map((socket) => socket.destroyed), mac: mac.map((socket) => socket.destroyed) };
    return { destroyed, cookie: cookieOf(res.headers['set-cookie']) };
  };
  const all = (value: boolean, n: number) => Array.from({ length: n }, () => value);
  const ended = { network: all(true, FROM_NETWORK.length), mac: all(false, FROM_THIS_MAC.length) };
  const kept = { network: all(false, FROM_NETWORK.length), mac: all(false, FROM_THIS_MAC.length) };
  const changes: [string, Omit<Req, 'host' | 'from'>][] = [
    ['turning the lock on', { method: 'POST', url: '/api/auth/enable', payload: { newPassword: LOCK_PASSWORD } }],
    ['a new password', { method: 'POST', url: '/api/auth/change', payload: { currentPassword: LOCK_PASSWORD, newPassword: NEW_PASSWORD } }],
    ['a new lock-after', { method: 'PUT', url: '/api/auth/lock-after', payload: { currentPassword: NEW_PASSWORD, lockAfter: '8h' } }],
  ];
  let cookie = ''; // each change is made with the session the one before it gave
  for (const [what, change] of changes) {
    const done = await across({ ...change, headers: { cookie } });
    assert.deepEqual(done.destroyed, ended, what);
    cookie = done.cookie;
  }
  // Lock now ends one session, this computer's own: the network's connections stay, and the lock keeps them out anyway.
  assert.deepEqual((await across({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })).destroyed, kept, 'Lock now');

  // A connection that has closed is no longer followed: the next end of every session does not touch it again.
  const closed = connect(PHONE);
  closed.destroy();
  await once(closed, 'close');
  const destroy = t.mock.method(closed, 'destroy');
  const login = await request(app, { ...ON_MAC, method: 'POST', url: '/api/auth/login', payload: { password: NEW_PASSWORD } });
  const change = await across({
    method: 'POST',
    url: '/api/auth/change',
    headers: { cookie: cookieOf(login.headers['set-cookie']) },
    payload: { currentPassword: NEW_PASSWORD, newPassword: LOCK_PASSWORD },
  });
  assert.deepEqual(change.destroyed, ended);
  assert.equal(destroy.mock.callCount(), 0, 'the closed connection was forgotten');
});

test('with phone access off, no connection is followed and nothing listens for the end of the sessions', async (t) => {
  /** How many listeners the app puts on the sessions' end. */
  const listeners = async (lan: boolean) => {
    let n = 0;
    const { app } = await lanApp(t, {
      lan,
      watchAuth: (auth) => {
        const listen = auth.onSessionsEnded;
        auth.onSessionsEnded = (fn) => {
          n++;
          return listen(fn);
        };
      },
    });
    return { app, n };
  };
  const on = await listeners(true);
  const off = await listeners(false);
  assert.equal(off.n, on.n - 1, 'only the event streams listen');
  const sockets = FROM_NETWORK.map((from) => {
    const socket = standIn(t, from);
    off.app.server.emit('connection', socket);
    return socket;
  });
  const turnedOn = await request(off.app, { ...ON_MAC, method: 'POST', url: '/api/auth/enable', payload: { newPassword: LOCK_PASSWORD } });
  assert.equal(turnedOn.statusCode, 204);
  assert.equal(sockets.some((socket) => socket.destroyed), false);
});

/** This computer's own IPv4 address on its Wi-Fi or Ethernet, if it has one: a connection to it does not come from loopback. */
const wifiAddress = Object.entries(networkInterfaces())
  .filter(([name]) => /^en\d+$/.test(name))
  .flatMap(([, addresses]) => addresses ?? [])
  .find(({ family, internal }) => family === 'IPv4' && !internal)?.address;

/** 32 MiB: more than the sockets' buffers hold, so a download that is not read stays under way. */
const VIDEO_SIZE = 32 * 1024 * 1024;

/**
 * A range download of `path` from `address` (by that address as Host), as a slow player makes it: once its answer has
 * begun, nothing is read until `finish`, which reads to the end of the answer and says whether it was all there.
 */
function download(t: TestContext, address: string, port: number, path: string) {
  let received = 0;
  let closed: Promise<void> | undefined;
  const started = new Promise<IncomingMessage>((resolve, reject) => {
    const headers = { host: `${address}:${port}`, range: 'bytes=0-' };
    const req: ClientRequest = httpRequest({ host: address, port, path, headers, agent: false }, (res) => {
      res.pause();
      res.on('data', (chunk: Buffer) => (received += chunk.length));
      res.on('error', () => {}); // an answer cut off mid-way, which the test looks for
      closed = new Promise((ended) => res.once('close', ended));
      resolve(res);
    });
    req.on('error', reject);
    req.end();
    t.after(() => req.destroy());
  });
  const finish = async () => {
    const res = await started;
    res.resume();
    await closed;
    return { complete: res.complete, received };
  };
  return { started, finish };
}

/** Turns the lock on from this computer, over a real socket to 127.0.0.1. */
const enable = (port: number) =>
  new Promise<{ status: number }>((resolve, reject) => {
    const body = JSON.stringify({ newPassword: LOCK_PASSWORD });
    const headers = { host: `127.0.0.1:${port}`, 'x-requested-by': 'postshelf', 'content-type': 'application/json' };
    const req = httpRequest({ host: '127.0.0.1', port, path: '/api/auth/enable', method: 'POST', headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.on('error', reject);
    req.end(body);
  });

test(
  'a video streaming to the network over a real socket stops when this computer turns the lock on; one streaming to this computer goes on',
  { skip: wifiAddress === undefined ? 'this computer has no Wi-Fi or Ethernet IPv4 address' : false },
  async (t) => {
    const wifi = wifiAddress as string;
    const port = await freePort();
    // This computer's network as phone access reads it, with the Wi-Fi address its interfaces really have.
    const network: NetworkInfo = {
      interfaces: () => ({ lo0: [iface('127.0.0.1', true, 8), iface('::1', true, 128)], en0: [iface(wifi)] }),
      hostname: () => 'Test-Mac',
      localHostName: async () => null,
      now: () => performance.now(),
    };
    const { app, db, config } = await buildTestApp({ port, config: { lan: true }, network });
    t.after(() => app.close());
    const id = insertParsedPost(db, makeParsedPost({ shortcode: 'L13VIDEO' }), { importId: null, source: 'export' });
    mkdirSync(join(config.mediaDir, 'ig_owner', 'L13VIDEO'), { recursive: true });
    writeFileSync(join(config.mediaDir, 'ig_owner', 'L13VIDEO', '01.mp4'), Buffer.alloc(VIDEO_SIZE, 1));
    db.prepare("UPDATE posts SET download_state = 'done', download_dir = 'ig_owner/L13VIDEO', download_bytes = 1 WHERE id = ?").run(id);
    await app.listen({ host: '::', port }); // as phone access listens: every interface, IPv4 too

    const path = `/api/posts/${id}/file/1`;
    const phone = download(t, wifi, port, path);
    const mac = download(t, '127.0.0.1', port, path);
    for (const res of [await phone.started, await mac.started]) assert.equal(res.statusCode, 206);
    assert.equal((await enable(port)).status, 204);
    const [onPhone, onMac] = [await phone.finish(), await mac.finish()];
    assert.equal(onPhone.complete, false, 'the download to the network ended mid-way');
    assert.ok(onPhone.received < VIDEO_SIZE, `${onPhone.received} of ${VIDEO_SIZE} bytes`);
    assert.deepEqual(onMac, { complete: true, received: VIDEO_SIZE }, "this computer's download went on to its end");
  },
);
