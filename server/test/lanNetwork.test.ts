import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalHostNameCheck, localName, NETWORK_HOSTS_TTL_MS, phoneBanner } from '../src/lan.ts';
import { lockLibrary, seedLibrary, tempDir } from './helpers.ts';
import { BRIDGE_IP, iface, lanApp, LINK_LOCAL, LOCKED, LOOPBACK_HOST, MAC_HOST, MAC_IP, MAC_IPV6, OPEN } from './support/lan.ts';
import { PHONE, PORT, request, standIn, UNEXPECTED_HOST, VPN_IP } from './support/lan.ts';

// Phone access answers only this computer's own Wi-Fi or Ethernet network (L9 of the phone-access plan): who is served at
// all, which of this computer's addresses name it, and its .local name, which comes from macOS (L3a).

const NOT_ON_THIS_NETWORK = { error: 'Not on this network', code: 'NOT_ON_THIS_NETWORK' };

/** Remote addresses that are served: on en0's subnets (IPv4, IPv4-mapped, link-local, global IPv6), or this computer itself. */
const SERVED = [PHONE, `::ffff:${PHONE}`, 'fe80::99%en0', '2001:db8:1::99', '127.0.0.1', '::1'];
/**
 * Remote addresses that are not: another subnet (bridge100's), a VPN peer (utun3's subnet), the internet over IPv6 and
 * IPv4, a carrier's shared range, a VPN peer as `::` sees it, and link-local peers on AirDrop's and a VPN's interface.
 */
const REFUSED = ['192.168.2.50', '10.8.0.9', '2001:db8:2::1', '8.8.8.8', '100.64.0.5', '::ffff:10.8.0.9', 'fe80::99%awdl0', 'fe80::99%utun3'];

/** A temp folder holding a built web app: its shell, index.html. */
function webBuild(): string {
  const dir = tempDir();
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  return dir;
}

test("only this computer and its own Wi-Fi or Ethernet network are served: others get 403 NOT_ON_THIS_NETWORK, lock on or off", async (t) => {
  const webDistDir = webBuild();
  for (const lockOn of [false, true]) {
    const { app, db } = await lanApp(t, { config: { webDistDir } });
    seedLibrary(db);
    if (lockOn) await lockLibrary(db);
    for (const from of REFUSED)
      for (const req of [{ url: '/api/posts' }, { url: '/' }, { url: '/api/health', host: 'evil.example' }]) {
        const res = await request(app, { ...req, from });
        const what = `${req.url} from ${from}, lock ${lockOn ? 'on' : 'off'}`;
        assert.equal(res.statusCode, 403, what);
        assert.deepEqual(res.json(), NOT_ON_THIS_NETWORK, what);
      }
    // As before: the app shell for everyone, the library while the lock is off (or with a session).
    for (const from of SERVED) {
      const what = `from ${from}, lock ${lockOn ? 'on' : 'off'}`;
      const shell = await request(app, { url: '/', from });
      assert.equal(shell.statusCode, 200, what);
      assert.match(shell.body, /<div id="root">/, what);
      const posts = await request(app, { url: '/api/posts', from });
      assert.equal(posts.statusCode, lockOn ? 401 : 200, what);
      if (lockOn) assert.deepEqual(posts.json(), LOCKED, what);
      else assert.equal(posts.json().items.length > 0, true, what);
    }
  }

  // With phone access off nothing changes: the server listens on 127.0.0.1 only, and refuses no address of its own.
  // Nor is macOS asked for the .local name, which could hold up every start for up to 3 s.
  let asked = 0;
  const localHostName = async () => {
    asked++;
    return 'Test-Mac';
  };
  const { app: macOnly } = await lanApp(t, { lan: false, localHostName, config: { webDistDir } });
  for (const from of REFUSED) assert.equal((await request(macOnly, { url: '/api/health', host: LOOPBACK_HOST, from })).statusCode, 200, from);
  assert.equal(asked, 0, 'scutil is never run');
});

test('a connection from outside the network is dropped before any of its HTTP is read; with phone access off none is', async (t) => {
  const { app } = await lanApp(t);
  for (const from of [...REFUSED, undefined]) {
    const socket = standIn(t, from);
    app.server.emit('connection', socket);
    assert.equal(socket.destroyed, true, String(from));
  }
  for (const from of SERVED) {
    const socket = standIn(t, from);
    app.server.emit('connection', socket);
    assert.equal(socket.destroyed, false, from);
  }

  const { app: macOnly } = await lanApp(t, { lan: false });
  assert.equal(macOnly.server.listenerCount('connection'), app.server.listenerCount('connection') - 1, 'no handler');
  for (const from of REFUSED) {
    const socket = standIn(t, from);
    macOnly.server.emit('connection', socket);
    assert.equal(socket.destroyed, false, from);
  }
});

test("the most specific subnet decides: a bridge or VPN inside the Wi-Fi's subnet keeps its peers out, a wider VPN does not keep the Wi-Fi out", async (t) => {
  const { app, interfaces } = await lanApp(t);
  // An office or hotel Wi-Fi with a /16, and inside it a virtual machine's bridge (a /23, as OrbStack's) and a VPN.
  interfaces.en0 = [iface(`${LINK_LOCAL}%en0`), iface('192.168.0.5', false, 16)];
  interfaces.bridge100 = [iface('192.168.139.3', false, 23)];
  interfaces.utun3 = [iface('192.168.200.2')];
  // An Ethernet /22 inside a VPN's /8; and an interface whose IPv6 subnet holds every IPv4 address in its mapped form
  // (`::/64`, which no real one has), where the Wi-Fi's /16 is a /112 and the Ethernet's /22 a /118: still the most
  // specific.
  interfaces.en1 = [iface('10.0.4.7', false, 22)];
  interfaces.utun4 = [iface('10.0.0.2', false, 8)];
  interfaces.gif0 = [iface('::5')];
  const served = ['192.168.5.20', '::ffff:192.168.5.20', '192.168.137.255', '192.168.140.0', '10.0.5.20', 'fe80::99%en0'];
  // The bridge's peers (its whole /23) and the VPNs', and a link-local address without the zone that would say which
  // interface it came in on: en0's, awdl0's and lo0's fe80::/64 hold it just as specifically.
  const refused = ['192.168.138.1', '192.168.139.5', '::ffff:192.168.139.5', '192.168.200.9', '10.9.0.1', 'fe80::99'];
  for (const from of served) {
    assert.equal((await request(app, { url: '/api/health', host: LOOPBACK_HOST, from })).statusCode, 200, from);
    const socket = standIn(t, from);
    app.server.emit('connection', socket);
    assert.equal(socket.destroyed, false, from);
  }
  for (const from of refused) {
    const res = await request(app, { url: '/api/posts', host: LOOPBACK_HOST, from });
    assert.equal(res.statusCode, 403, from);
    assert.deepEqual(res.json(), NOT_ON_THIS_NETWORK, from);
    const socket = standIn(t, from);
    app.server.emit('connection', socket);
    assert.equal(socket.destroyed, true, from);
  }
});

test("a phone opens this computer by its Wi-Fi or Ethernet addresses and .local name, never by a VPN's, AirDrop's or a bridge's", async (t) => {
  const { app, interfaces } = await lanApp(t);
  const status = async (host: string, headers: Record<string, string> = {}) => (await request(app, { url: '/api/health', host, headers })).statusCode;
  for (const host of [LOOPBACK_HOST, `localhost:${PORT}`, MAC_HOST, `[${LINK_LOCAL}]:${PORT}`, `[${MAC_IPV6}]:${PORT}`, `test-mac.local:${PORT}`])
    assert.equal(await status(host), 200, host);
  // lo0's ::1 is no longer one: the loopback hosts are 127.0.0.1 and localhost, as with phone access off.
  for (const host of [`${VPN_IP}:${PORT}`, `[fe80::2]:${PORT}`, `${BRIDGE_IP}:${PORT}`, `[fd07::5]:${PORT}`, `[::1]:${PORT}`]) {
    const res = await request(app, { url: '/api/health', host });
    assert.equal(res.statusCode, 403, host);
    assert.deepEqual(res.json(), UNEXPECTED_HOST, host);
  }
  // Origins follow the hosts.
  const label = (origin: string) =>
    request(app, { method: 'POST', url: '/api/labels', headers: { origin }, payload: { name: origin, color: '#3b82f6' } });
  assert.equal((await label(`http://${MAC_HOST}`)).statusCode, 201);
  assert.deepEqual((await label(`http://${VPN_IP}:${PORT}`)).json(), { error: 'Origin not allowed', code: 'FORBIDDEN' });
  // An Ethernet interface counts as Wi-Fi does.
  interfaces.en7 = [iface('10.0.0.9')];
  assert.equal(await status(`10.0.0.9:${PORT}`), 200);
});

test("this computer's network is read anew at most every 2 s: a new one is served without a restart, a refusal reads nothing", async (t) => {
  const { app, interfaces, clock } = await lanApp(t);
  // The loopback Host is this computer's whatever its network: only the remote address is looked at.
  const status = async (from: string) => (await request(app, { url: '/api/health', host: LOOPBACK_HOST, from })).statusCode;
  assert.equal(await status(PHONE), 200);
  assert.equal(clock.reads, 1);
  for (const from of REFUSED) assert.equal(await status(from), 403, from);
  assert.equal(clock.reads, 1, 'a refused address reads nothing until the reading is 2 s old');

  // The computer joins another network (a DHCP change, another Wi-Fi): its phones are served once the reading is 2 s old.
  // This one is a /22 (10.0.4.0 to 10.0.7.255, as an Eero's): the interface's own prefix decides, to its last address.
  interfaces.en0 = [iface('10.0.4.7', false, 22)];
  assert.equal(await status('10.0.7.50'), 403);
  clock.now += NETWORK_HOSTS_TTL_MS - 1;
  assert.equal(await status('10.0.7.50'), 403, 'kept');
  clock.now += 1;
  assert.equal(await status('10.0.7.50'), 200, 'read again');
  for (const from of ['10.0.4.1', '10.0.7.254']) assert.equal(await status(from), 200, from);
  for (const from of ['10.0.3.255', '10.0.8.1']) assert.equal(await status(from), 403, `${from}, just outside`);
  assert.equal(await status(PHONE), 403, 'the network it left');
  assert.equal(clock.reads, 2);
  clock.now += NETWORK_HOSTS_TTL_MS;
  for (const from of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(await status(from), 200, from);
  assert.equal(clock.reads, 2, 'this computer itself needs no reading');
});

test("the .local name is macOS's own LocalHostName, asked once; when that fails or is blank, the host name's", async (t) => {
  let runs = 0;
  const localHostName = createLocalHostNameCheck(async () => {
    runs++;
    return 'Test-Mac\n';
  });
  // As on this computer: it has no host name set, so os.hostname() is its Wi-Fi address.
  const { app, clock, network } = await lanApp(t, { hostname: MAC_IP, localHostName });
  for (const host of [`test-mac.local:${PORT}`, `Test-Mac.LOCAL:${PORT}`]) {
    assert.equal((await request(app, { url: '/api/health', host })).statusCode, 200, host);
    clock.now += NETWORK_HOSTS_TTL_MS;
  }
  assert.equal(await localName(network), 'Test-Mac.local');
  const banner = phoneBanner(PORT, await localName(network), network.interfaces(), false);
  assert.deepEqual(banner.slice(0, 3), [OPEN, `  http://Test-Mac.local:${PORT}`, `  http://${MAC_IP}:${PORT}`]);
  assert.equal(runs, 1, 'scutil is run once');

  // macOS's name wins over a host name that is set and different (the user's, or a DHCP server's).
  const { app: named, network: namedNetwork } = await lanApp(t, {
    hostname: 'Other-Mac',
    localHostName: createLocalHostNameCheck(async () => 'Test-Mac\n'),
  });
  assert.equal((await request(named, { url: '/api/health', host: `test-mac.local:${PORT}` })).statusCode, 200);
  const hostName = await request(named, { url: '/api/health', host: `other-mac.local:${PORT}` });
  assert.equal(hostName.statusCode, 403);
  assert.deepEqual(hostName.json(), UNEXPECTED_HOST);
  assert.equal(await localName(namedNetwork), 'Test-Mac.local');
  assert.equal(phoneBanner(PORT, await localName(namedNetwork), namedNetwork.interfaces(), false)[1], `  http://Test-Mac.local:${PORT}`);

  const failures: [string, () => Promise<string | null>][] = [
    ['fails', async () => null],
    ['throws', async () => Promise.reject(new Error('scutil went away'))],
    ['is blank', async () => ' \n'],
    ['is an address', async () => '192.168.1.107\n'],
  ];
  for (const [what, run] of failures) {
    const { app: other, network: otherNetwork } = await lanApp(t, { hostname: 'Other-Mac', localHostName: createLocalHostNameCheck(run) });
    assert.equal((await request(other, { url: '/api/health', host: `other-mac.local:${PORT}` })).statusCode, 200, what);
    assert.equal((await request(other, { url: '/api/health', host: `test-mac.local:${PORT}` })).statusCode, 403, what);
    assert.equal(await localName(otherNetwork), 'Other-Mac.local', what);
    // And on a Mac like this one, there is then no .local name at all: the banner gives the addresses alone.
    const { network: asHere } = await lanApp(t, { hostname: MAC_IP, localHostName: createLocalHostNameCheck(run) });
    assert.equal(await localName(asHere), null, what);
    assert.deepEqual(phoneBanner(PORT, await localName(asHere), asHere.interfaces(), false).slice(0, 2), [OPEN, `  http://${MAC_IP}:${PORT}`], what);
  }
});
