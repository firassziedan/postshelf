import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { getPairedOrigin, getPairingCode } from '../src/bridge/pairing.ts';
import { BRIDGE_PROTOCOL } from '../src/bridge/protocol.ts';
import { bonjourName, NETWORK_HOSTS_TTL_MS, phoneBanner } from '../src/lan.ts';
import type { NetworkInfo } from '../src/lan.ts';
import { LOCK_PASSWORD, lockLibrary, seedLibrary, serveTestApp } from './helpers.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { FAKE_EXTENSION_ORIGIN } from './support/fakeExtension.ts';
import { BRIDGE_IP, iface, KEEP_USING, lanApp, LINK_LOCAL, LOCK_ON, LOCKED, LOOPBACK_HOST, MAC_HOST, MAC_IP } from './support/lan.ts';
import { macInterfaces, ON_MAC, OPEN, PHONE, PORT, request, UNEXPECTED_HOST, VPN_IP, WARNING } from './support/lan.ts';
import type { Req } from './support/lan.ts';

// Phone access over Wi-Fi (IGD_LAN, rulings L1-L7 and L10 of the phone-access plan): which Host and Origin headers are
// accepted, the password routes and PostShelf Bridge that answer only this computer, what a browser may store, and the lines
// printed at startup. Which connections are served at all (L9) and the .local name (L3a): lanNetwork.test.ts.

const ORIGIN_NOT_ALLOWED = { error: 'Origin not allowed', code: 'FORBIDDEN' };
const ONLY_ON_THIS_MAC = { error: 'The password lock can be used only on the computer this dashboard runs on.', code: 'ONLY_ON_THIS_MAC' };

test('the .local name comes from the hostname, with .local added when missing; an address is no name', () => {
  for (const hostname of ['Test-Mac', 'Test-Mac.local']) assert.equal(bonjourName(hostname), 'Test-Mac.local', hostname);
  assert.equal(bonjourName('Test-Mac.LOCAL'), 'Test-Mac.LOCAL');
  // macOS answers with the Wi-Fi address when no host name is set: there is no Bonjour name to read from it.
  for (const hostname of ['192.168.1.107', 'fe80::1', '', '  ']) assert.equal(bonjourName(hostname), null, hostname);
});

test("the startup lines: the .local address first, then each IPv4 address of this computer's Wi-Fi and Ethernet, then this computer's own, then the warning", () => {
  // Not a VPN's (utun3), a bridge's (bridge100) or any other interface's that is not en<n>: a phone could not open those.
  const others = ['llw0', 'ipsec0', 'ppp0', 'tun0', 'tap0', 'gif0', 'stf0', 'bridge0', 'en', 'enx0', 'utun0en0'];
  const interfaces = {
    ...macInterfaces(),
    en7: [iface('10.0.0.9')], // Ethernet counts as Wi-Fi does
    ...Object.fromEntries(others.map((name, i) => [name, [iface(`10.9.${i}.1`)]])),
  };
  const addresses = [OPEN, `  http://Test-Mac.local:${PORT}`, `  http://${MAC_IP}:${PORT}`, `  http://10.0.0.9:${PORT}`];
  // This computer's own .local and Wi-Fi addresses are plain http too, where the lock cannot open (L13): it keeps its own.
  assert.deepEqual(phoneBanner(PORT, 'Test-Mac.local', interfaces, false), [...addresses, KEEP_USING, WARNING]);
  assert.deepEqual(phoneBanner(PORT, 'Test-Mac.local', interfaces, true), [...addresses, KEEP_USING, WARNING, LOCK_ON]);
  for (const line of phoneBanner(PORT, 'Test-Mac.local', interfaces, false))
    for (const address of [VPN_IP, BRIDGE_IP, '10.9.']) assert.equal(line.includes(address), false, line);
  // No .local name to give (the hostname is an address): the addresses alone.
  assert.deepEqual(phoneBanner(PORT, null, macInterfaces(), false), [OPEN, `  http://${MAC_IP}:${PORT}`, KEEP_USING, WARNING]);
  assert.equal(phoneBanner(4317, null, macInterfaces(), false).at(-2), 'On this computer, keep using http://127.0.0.1:4317.');
});

test('with phone access off, only the loopback hosts pass: not this computer\'s address, nor its .local name', async (t) => {
  const { app } = await lanApp(t, { lan: false });
  for (const host of [LOOPBACK_HOST, `localhost:${PORT}`])
    assert.equal((await request(app, { url: '/api/health', ...ON_MAC, host })).statusCode, 200, host);
  for (const host of [MAC_HOST, `[${LINK_LOCAL}]:${PORT}`, `test-mac.local:${PORT}`]) {
    const res = await request(app, { url: '/api/health', ...ON_MAC, host });
    assert.equal(res.statusCode, 403, host);
    assert.deepEqual(res.json(), UNEXPECTED_HOST, host);
  }
});

for (const hostname of ['Test-Mac', 'Test-Mac.local'])
  test(`with phone access on, this computer's own addresses and .local name pass, and no other name (hostname ${hostname})`, async (t) => {
    const { app } = await lanApp(t, { hostname });
    const accepted = [
      LOOPBACK_HOST,
      `localhost:${PORT}`,
      MAC_HOST,
      `[${LINK_LOCAL}]:${PORT}`,
      `test-mac.local:${PORT}`,
      `Test-Mac.local:${PORT}`,
      `TEST-MAC.LOCAL:${PORT}`,
    ];
    for (const host of accepted) assert.equal((await request(app, { url: '/api/health', host })).statusCode, 200, host);
    const refused = [
      `evil.example:${PORT}`,
      `${PHONE}:${PORT}`, // another device's address
      `test-mac.local:${PORT + 1}`,
      `${MAC_IP}:${PORT + 1}`,
      MAC_IP,
      'test-mac.local',
      `test-mac:${PORT}`,
      `test-mac.local.evil.example:${PORT}`,
      `evil.test-mac.local:${PORT}`,
      `${MAC_HOST}.evil.example`,
      `[${LINK_LOCAL}%en0]:${PORT}`,
      `${LINK_LOCAL}:${PORT}`,
      `${MAC_IP}.local:${PORT}`,
    ];
    for (const host of refused) {
      const res = await request(app, { url: '/api/health', host });
      assert.equal(res.statusCode, 403, host);
      assert.deepEqual(res.json(), UNEXPECTED_HOST, host);
    }
  });

test('with phone access on, a request without a Host header is still refused', async (t) => {
  const network: NetworkInfo = { interfaces: macInterfaces, hostname: () => 'Test-Mac', localHostName: async () => null, now: () => 0 };
  const { port } = await serveTestApp(t, { config: { lan: true }, network });
  // HTTP/1.0 may leave the Host out (Node refuses an HTTP/1.1 request without one before the app sees it).
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write('GET /api/health HTTP/1.0\r\n\r\n'));
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (text += chunk));
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
  assert.match(answer, /^HTTP\/1\.1 403 /);
  assert.ok(answer.endsWith(JSON.stringify(UNEXPECTED_HOST)), answer);
});

test('an address the computer gets later (a DHCP change) is accepted at once, and one it lost is refused within 2 s', async (t) => {
  const { app, interfaces, clock } = await lanApp(t);
  const status = async (host: string) => (await request(app, { url: '/api/health', host })).statusCode;
  assert.equal(await status(MAC_HOST), 200);
  assert.equal(await status(`192.168.1.200:${PORT}`), 403);
  interfaces.en0 = [iface('192.168.1.200')];
  assert.equal(await status(`192.168.1.200:${PORT}`), 200, 'the new address, at its first request');
  assert.equal(await status(MAC_HOST), 403, 'the address the computer no longer has');
  assert.equal(await status(`test-mac.local:${PORT}`), 200, 'the name stays');

  // An address the computer lost may pass while the names kept are younger than 2 s; not once they are that old.
  interfaces.en0 = [iface(MAC_IP)];
  assert.equal(await status(MAC_HOST), 200);
  interfaces.en0 = [iface('192.168.1.200')];
  clock.now += NETWORK_HOSTS_TTL_MS - 1;
  assert.equal(await status(MAC_HOST), 200, 'kept');
  clock.now += 1;
  assert.equal(await status(MAC_HOST), 403, 'read again');
});

test("a phone's many requests read this computer's addresses once every 2 s, and each request at most once", async (t) => {
  const { app, clock } = await lanApp(t);
  const health = async (host: string) => (await request(app, { url: '/api/health', host })).statusCode;
  for (let i = 0; i < 20; i++) assert.equal(await health(MAC_HOST), 200);
  assert.equal(clock.reads, 1, 'twenty requests, one reading');
  for (const host of [LOOPBACK_HOST, `localhost:${PORT}`]) assert.equal(await health(host), 200);
  assert.equal(clock.reads, 1, 'the loopback hosts need no reading');

  clock.now += NETWORK_HOSTS_TTL_MS;
  let n = 0;
  const label = (origin: string) =>
    request(app, { method: 'POST', url: '/api/labels', headers: { origin }, payload: { name: `L${++n}`, color: '#3b82f6' } });
  assert.equal((await label(`http://${MAC_HOST}`)).statusCode, 201);
  assert.equal(clock.reads, 2, 'the Host and the Origin share one reading');
  // A name that is not among them is looked up once more before it is refused, and only once in a request.
  assert.equal(await health(`evil.example:${PORT}`), 403);
  assert.equal(clock.reads, 3);
  assert.equal((await label(`http://${PHONE}:${PORT}`)).statusCode, 403);
  assert.equal(clock.reads, 4);
  clock.now += NETWORK_HOSTS_TTL_MS;
  assert.equal(await health(`evil.example:${PORT}`), 403);
  assert.equal(clock.reads, 5, 'names that were old are read once, not again for the miss');

  const { app: macOnly, clock: macOnlyClock } = await lanApp(t, { lan: false });
  for (const host of [LOOPBACK_HOST, MAC_HOST, `test-mac.local:${PORT}`]) await request(macOnly, { url: '/api/health', host });
  assert.equal(macOnlyClock.reads, 0, 'with phone access off, never');
});

test('with phone access on, a write may come from a page on this computer\'s address or .local name, and from no other origin', async (t) => {
  const { app } = await lanApp(t);
  let n = 0;
  const createLabel = (host: string, origin: string) =>
    request(app, { method: 'POST', url: '/api/labels', host, headers: { origin }, payload: { name: `L${++n}`, color: '#3b82f6' } });
  assert.equal((await createLabel(MAC_HOST, `http://${MAC_HOST}`)).statusCode, 201);
  assert.equal((await createLabel(`test-mac.local:${PORT}`, `http://test-mac.local:${PORT}`)).statusCode, 201);
  assert.equal((await createLabel(`[${LINK_LOCAL}]:${PORT}`, `http://[${LINK_LOCAL}]:${PORT}`)).statusCode, 201);
  assert.equal((await createLabel(MAC_HOST, 'http://localhost:5173')).statusCode, 201, 'the dev origins stay');
  const refused = [
    'http://evil.example',
    `https://${MAC_HOST}`,
    `http://${MAC_IP}:${PORT + 1}`,
    `http://${PHONE}:${PORT}`,
    `http://${MAC_HOST}/`,
    `http://evil.example@${MAC_HOST}`,
    `http://test-mac.local.evil.example:${PORT}`,
    'null',
  ];
  for (const origin of refused) {
    const res = await createLabel(MAC_HOST, origin);
    assert.equal(res.statusCode, 403, origin);
    assert.deepEqual(res.json(), ORIGIN_NOT_ALLOWED, origin);
  }
  assert.equal((await request(app, { url: '/api/labels' })).json().length, 4);

  const { app: macOnly } = await lanApp(t, { lan: false });
  const payload = { name: 'L', color: '#3b82f6' };
  const res = await request(macOnly, { method: 'POST', url: '/api/labels', ...ON_MAC, headers: { origin: `http://${MAC_HOST}` }, payload });
  assert.deepEqual(res.json(), ORIGIN_NOT_ALLOWED, 'with phone access off, the Wi-Fi origin is refused as before');
});

const NEW_PASSWORD = 'a quiet lighthouse keeper';
/** The password routes (L4), each with a body it would accept from this computer. */
const PASSWORD_ROUTES: Req[] = [
  { method: 'POST', url: '/api/auth/login', payload: { password: LOCK_PASSWORD } },
  { method: 'POST', url: '/api/auth/enable', payload: { newPassword: NEW_PASSWORD } },
  { method: 'POST', url: '/api/auth/change', payload: { currentPassword: LOCK_PASSWORD, newPassword: NEW_PASSWORD } },
  { method: 'PUT', url: '/api/auth/lock-after', payload: { currentPassword: LOCK_PASSWORD, lockAfter: '8h' } },
  { method: 'POST', url: '/api/auth/disable', payload: { currentPassword: LOCK_PASSWORD } },
];
const passwordHash = (db: Database) => db.prepare("SELECT value FROM settings WHERE key = 'auth.passwordHash'").get();

for (const lan of [true, false])
  test(`the password routes answer only this computer, with the lock on and off (phone access ${lan ? 'on' : 'off'})`, async (t) => {
    const host = lan ? MAC_HOST : LOOPBACK_HOST;
    for (const lockOn of [false, true]) {
      const ctx = await lanApp(t, { lan });
      // With the lock on the request carries this computer's live session, which counts only from this computer (L13): from the
      // network the guard refuses the private routes first, as for no session. Login is public, and refuses it itself.
      const cookie = lockOn ? (await lockLibrary(ctx.db)).cookie : undefined;
      const hashBefore = passwordHash(ctx.db);
      for (const from of [PHONE, `::ffff:${PHONE}`, MAC_IP, '127.0.0.2'])
        for (const route of PASSWORD_ROUTES) {
          const res = await request(ctx.app, { ...route, host, from, headers: cookie ? { cookie } : {} });
          const what = `${route.url} from ${from}, lock ${lockOn ? 'on' : 'off'}`;
          const locked = lockOn && route.url !== '/api/auth/login';
          assert.equal(res.statusCode, locked ? 401 : 403, what);
          assert.deepEqual(res.json(), locked ? LOCKED : ONLY_ON_THIS_MAC, what);
          assert.equal(res.headers['set-cookie'], undefined, what);
        }
      assert.equal(ctx.auth.isEnabled(), lockOn, 'nothing turned the lock on or off');
      assert.deepEqual(passwordHash(ctx.db), hashBefore, 'nor changed the password');
      if (cookie)
        assert.equal((await request(ctx.app, { url: '/api/posts', ...ON_MAC, headers: { cookie } })).statusCode, 200, 'the session stays');
    }
  });

test('every loopback address is this computer: a login from each still works', async (t) => {
  const { app, db } = await lanApp(t);
  await lockLibrary(db);
  for (const from of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    const res = await request(app, { method: 'POST', url: '/api/auth/login', host: LOOPBACK_HOST, from, payload: { password: LOCK_PASSWORD } });
    assert.equal(res.statusCode, 204, from);
  }
});

test('logins refused from the network count no try: the right password from this computer works at once after six', async (t) => {
  const { app, db } = await lanApp(t);
  await lockLibrary(db);
  for (let i = 0; i < 6; i++) {
    const res = await request(app, { method: 'POST', url: '/api/auth/login', payload: { password: 'not the password at all' } });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.json(), ONLY_ON_THIS_MAC);
  }
  const failures = db.prepare("SELECT value FROM settings WHERE key = 'auth.failures'").get();
  assert.equal(failures, undefined, 'no try was counted');
  const login = await request(app, { method: 'POST', url: '/api/auth/login', ...ON_MAC, payload: { password: LOCK_PASSWORD } });
  assert.equal(login.statusCode, 204, login.body);
});

test('the lock decides who gets in from the network: with it off the phone reads as the computer does, with it on it is locked out', async (t) => {
  const { app, db } = await lanApp(t);
  seedLibrary(db);
  const onMac = await request(app, { url: '/api/posts', ...ON_MAC });
  const onPhone = await request(app, { url: '/api/posts' });
  assert.equal(onPhone.statusCode, 200);
  assert.deepEqual(onPhone.json(), onMac.json());
  // The lock's status, forget and logout stay open to the network (L4): the phone's page asks them (L6, A12d).
  const status = await request(app, { url: '/api/auth/status' });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().enabled, false);
  assert.deepEqual(status.json(), (await request(app, { url: '/api/auth/status', ...ON_MAC })).json());
  for (const url of ['/api/auth/forget', '/api/auth/logout'])
    assert.equal((await request(app, { method: 'POST', url })).statusCode, 204, url);

  await lockLibrary(db);
  const locked = await request(app, { url: '/api/posts' });
  assert.equal(locked.statusCode, 401);
  assert.deepEqual(locked.json(), LOCKED);
  const lockedStatus = await request(app, { url: '/api/auth/status' });
  assert.equal(lockedStatus.statusCode, 200);
  assert.deepEqual(lockedStatus.json(), { enabled: true, unlocked: false });
  assert.equal((await request(app, { method: 'POST', url: '/api/auth/forget' })).statusCode, 204);
});

test("the status says phone access is on only where it says the lock's settings: unlocked, or with the lock off (L12, A11a)", async (t) => {
  const { app, db } = await lanApp(t);
  const status = async (req: Partial<Req> = {}) => (await request(app, { url: '/api/auth/status', ...req })).json();
  const off = { enabled: false, unlocked: true, lockAfter: '30m', phoneAccess: true };
  assert.deepEqual(await status(ON_MAC), off);
  assert.deepEqual(await status(), off, 'the phone, as the computer');
  const { cookie } = await lockLibrary(db);
  const unlocked = { enabled: true, unlocked: true, lockAfter: '30m', phoneAccess: true };
  assert.deepEqual(await status({ ...ON_MAC, headers: { cookie } }), unlocked);
  for (const lockedOut of [ON_MAC, {}])
    assert.deepEqual(await status(lockedOut), { enabled: true, unlocked: false }, 'locked out: it says less');

  // With phone access off, nothing changes.
  const macOnly = await lanApp(t, { lan: false });
  const onMac = async (cookie?: string) =>
    (await request(macOnly.app, { url: '/api/auth/status', ...ON_MAC, headers: cookie ? { cookie } : {} })).json();
  assert.deepEqual(await onMac(), { enabled: false, unlocked: true, lockAfter: '30m' });
  const session = await lockLibrary(macOnly.db);
  assert.deepEqual(await onMac(session.cookie), { enabled: true, unlocked: true, lockAfter: '30m' });
  assert.deepEqual(await onMac(), { enabled: true, unlocked: false });
});

const EXT = FAKE_EXTENSION_ORIGIN;
const NOT_PAIRED = { error: 'Bridge not paired', code: 'FORBIDDEN' };
const PAIR_ON_THIS_MAC = { error: 'PostShelf Bridge can be paired only on the computer this dashboard runs on.', code: 'ONLY_ON_THIS_MAC' };

for (const lan of [true, false])
  test(`PostShelf Bridge and its pairing code answer only this computer (phone access ${lan ? 'on' : 'off'})`, async (t) => {
    const { app, db, instagram } = await lanApp(t, { lan });
    const host = lan ? MAC_HOST : LOOPBACK_HOST;
    const code = getPairingCode(db);
    const handshake = {
      origin: EXT,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-protocol': `${BRIDGE_PROTOCOL}, ${code}`,
    };
    const bridge: Req[] = [
      { url: '/api/bridge/check', headers: { origin: EXT, 'x-bridge-token': code } },
      { url: '/api/bridge', headers: handshake },
    ];
    for (const from of [PHONE, `::ffff:${PHONE}`]) {
      for (const req of bridge) {
        const res = await request(app, { ...req, host, from });
        assert.equal(res.statusCode, 403, `${req.url} from ${from}`);
        assert.deepEqual(res.json(), NOT_PAIRED, `${req.url} from ${from}`);
      }
      for (const req of [{ url: '/api/instagram/pairing' }, { method: 'POST', url: '/api/instagram/pairing/regenerate' }] as Req[]) {
        const res = await request(app, { ...req, host, from });
        assert.equal(res.statusCode, 403, `${req.url} from ${from}`);
        assert.deepEqual(res.json(), PAIR_ON_THIS_MAC, `${req.url} from ${from}`);
        assert.ok(!res.body.includes(code));
      }
    }
    assert.equal(getPairingCode(db), code, 'no new code was made');
    assert.equal(getPairedOrigin(db), null, 'the refused check pinned no extension');
    assert.equal(instagram.hub.state().connected, false);

    // From this computer, the same requests go through as before (inject cannot upgrade, so the socket's answer is a 404).
    assert.equal((await request(app, { ...bridge[0], ...ON_MAC })).statusCode, 200);
    assert.equal((await request(app, { ...bridge[1], ...ON_MAC })).statusCode, 404);
    assert.deepEqual((await request(app, { url: '/api/instagram/pairing', ...ON_MAC })).json(), { code });
  });

test('the password routes refuse the network before its body is read: too large, not JSON, or not their shape', async (t) => {
  const { app } = await lanApp(t);
  for (const route of PASSWORD_ROUTES) {
    const bodies: [string, object | string, Record<string, string>, number][] = [
      ['too large', { password: 'x'.repeat(5000) }, {}, 413],
      ['not JSON', '{not json', { 'content-type': 'application/json' }, 400],
      ['an extra property', { ...(route.payload as object), extra: true }, {}, 400],
    ];
    for (const [what, payload, headers, fromMac] of bodies) {
      const res = await request(app, { ...route, payload, headers });
      assert.equal(res.statusCode, 403, `${route.url}, ${what}`);
      assert.deepEqual(res.json(), ONLY_ON_THIS_MAC, `${route.url}, ${what}`);
      // From this computer the same body is read, and refused for what it is.
      assert.equal((await request(app, { ...route, ...ON_MAC, payload, headers })).statusCode, fromMac, `${route.url}, ${what}`);
    }
  }
});

test('a request a proxy on this computer passed on is this computer\'s only when every address it names is loopback', async (t) => {
  // The Vite dev server's proxy names its client in x-forwarded-for: a phone through `vite --host` is not this computer.
  const { app, db } = await lanApp(t, { lan: false });
  const code = getPairingCode(db);
  const login = (headers: Record<string, string>) =>
    request(app, { method: 'POST', url: '/api/auth/login', ...ON_MAC, headers, payload: { password: LOCK_PASSWORD } });
  for (const forwardedFor of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.0.1, ::1'])
    assert.equal((await login({ 'x-forwarded-for': forwardedFor })).json().code, 'NOT_ENABLED', forwardedFor);
  const network: Record<string, string>[] = [
    { 'x-forwarded-for': PHONE },
    { 'x-forwarded-for': `127.0.0.1,${PHONE}` }, // what the proxy makes of a forged header
    { 'x-forwarded-for': `${PHONE}, 127.0.0.1` },
    { 'x-forwarded-for': MAC_IP },
    { 'x-forwarded-for': '' },
    { forwarded: 'for=127.0.0.1' }, // nothing here sends it
  ];
  for (const headers of network) {
    const res = await login(headers);
    assert.equal(res.statusCode, 403, JSON.stringify(headers));
    assert.deepEqual(res.json(), ONLY_ON_THIS_MAC, JSON.stringify(headers));
  }
  // PostShelf Bridge and its pairing code too (L5).
  const viaProxy = { ...ON_MAC, headers: { 'x-forwarded-for': PHONE } };
  const pairing = await request(app, { url: '/api/instagram/pairing', ...viaProxy });
  assert.equal(pairing.statusCode, 403);
  assert.deepEqual(pairing.json(), PAIR_ON_THIS_MAC);
  const check = await request(app, { url: '/api/bridge/check', ...viaProxy, headers: { ...viaProxy.headers, 'x-bridge-token': code } });
  assert.equal(check.statusCode, 403);
  assert.deepEqual(check.json(), NOT_PAIRED);
});

test('a browser on another device stores nothing, whatever the lock: over plain http nothing could make it forget', async (t) => {
  const { app, db, config } = await lanApp(t);
  mkdirSync(config.thumbsDir, { recursive: true });
  writeFileSync(join(config.thumbsDir, 'P1.jpg'), JPEG_BYTES);
  const url = `/api/posts/${seedLibrary(db).p1}/thumb?v=1`;
  assert.equal((await request(app, { url, ...ON_MAC })).headers['cache-control'], 'private, max-age=31536000, immutable');
  const onPhone = await request(app, { url });
  assert.equal(onPhone.statusCode, 200);
  assert.equal(onPhone.headers['cache-control'], 'no-store');
  assert.deepEqual(onPhone.rawPayload, JPEG_BYTES);
  const throughProxy = await request(app, { url, ...ON_MAC, headers: { 'x-forwarded-for': PHONE } });
  assert.equal(throughProxy.headers['cache-control'], 'no-store', 'a phone through the dev server');
  // An API answer that says nothing about caching: stored on this computer (A12d clears it there), nowhere else.
  assert.equal((await request(app, { url: '/api/posts', ...ON_MAC })).headers['cache-control'], undefined);
  const posts = await request(app, { url: '/api/posts' });
  assert.equal(posts.statusCode, 200);
  assert.equal(posts.headers['cache-control'], 'no-store');
  // The socket is this computer's, the browser is not: the proxy names the phone.
  const postsThroughProxy = await request(app, { url: '/api/posts', ...ON_MAC, headers: { 'x-forwarded-for': PHONE } });
  assert.equal(postsThroughProxy.statusCode, 200);
  assert.equal(postsThroughProxy.headers['cache-control'], 'no-store', 'a phone through the dev server');
});

for (const lan of [true, false]) {
  test(`this computer's browser stores answers only on a page at a loopback name, not by its .local name (phone access ${lan ? 'on' : 'off'})`, async (t) => {
    // macOS resolves its own .local name to loopback first: a page at http://test-mac.local reaches the server from ::1,
    // yet it is plain http on a network name, whose browser ignores the Clear-Site-Data that makes it forget (A12d).
    const { app, db, config } = await lanApp(t, { lan });
    mkdirSync(config.thumbsDir, { recursive: true });
    writeFileSync(join(config.thumbsDir, 'P1.jpg'), JPEG_BYTES);
    const thumb = `/api/posts/${seedLibrary(db).p1}/thumb?v=1`;
    /** Through the dev server's proxy on this computer: Host is the API's own, the browser's own Host is in x-forwarded-host. */
    const viaDevServer = (browserHost: string, from = '::1'): Omit<Req, 'url'> => ({
      host: LOOPBACK_HOST,
      from,
      headers: { 'x-forwarded-for': from, 'x-forwarded-host': browserHost },
    });
    /** The cache-control of a thumbnail, and of an API answer that says nothing about caching. */
    const cacheControl = async (req: Omit<Req, 'url'>) => {
      const answers = [await request(app, { ...req, url: thumb }), await request(app, { ...req, url: '/api/posts' })];
      for (const res of answers) assert.equal(res.statusCode, 200, JSON.stringify(req));
      return answers.map((res) => res.headers['cache-control']);
    };
    const notLoopback: Omit<Req, 'url'>[] = [
      ...(lan
        ? [
            { host: `test-mac.local:${PORT}`, from: '::1' },
            { host: `Test-Mac.LOCAL:${PORT}`, from: '127.0.0.1' },
            { host: `test-mac.local:${PORT}`, from: '::ffff:127.0.0.1' },
            { host: `[${LINK_LOCAL}]:${PORT}`, from: '::1' },
          ]
        : []),
      // A loopback name, but not this computer's browser: another device's, by its socket or as the dev server's proxy names it.
      { host: `localhost:${PORT}`, from: PHONE },
      { host: LOOPBACK_HOST, from: '::1', headers: { 'x-forwarded-for': PHONE, 'x-forwarded-host': 'localhost:5173' } },
      viaDevServer('test-mac.local:5173'),
      viaDevServer('Test-Mac.local:5173', '127.0.0.1'),
      viaDevServer(`${MAC_IP}:5173`),
      viaDevServer('localhost:5173, test-mac.local:5173'), // each name it gives must be a loopback one
      { host: LOOPBACK_HOST, from: '::1', headers: { 'x-forwarded-for': '::1' } }, // a proxy that does not name it
    ];
    for (const req of notLoopback) assert.deepEqual(await cacheControl(req), ['no-store', 'no-store'], JSON.stringify(req));
    const loopback: Omit<Req, 'url'>[] = [
      ON_MAC,
      { host: `localhost:${PORT}`, from: '::1' },
      { host: `LocalHost:${PORT}`, from: '::ffff:127.0.0.1' },
      viaDevServer('localhost:5173', '127.0.0.1'),
      viaDevServer('127.0.0.1:5173'),
      viaDevServer('[::1]:5173'),
    ];
    const stored = ['private, max-age=31536000, immutable', undefined];
    for (const req of loopback) assert.deepEqual(await cacheControl(req), stored, JSON.stringify(req));
  });
}
