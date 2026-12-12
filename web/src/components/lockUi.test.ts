import './testTsx.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import type { AuthStatus, LockAfter } from '../../../shared/auth.ts';
import type { BridgeState } from '../../../shared/instagram.ts';
import type { Auth, AuthView, ReadOutcome } from '../api/auth.ts';
import { BAD_PASSWORD, resetAuthHarness, started, unreachable } from '../api/authHarness.ts';
import { AuthContext } from '../api/authHooks.ts';
import { instagramKeys, pairingCodeOptions } from '../api/instagram.ts';
import { fakeServer, flush } from '../api/testHarness.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import type { Answer } from './LockScreen.tsx';

// What the lock shows, rendered with react-dom/server: the gate in each of its states (A14), the lock screen when the
// server cannot be reached (A14f), the sidebar's Lock, the Lock after menu (A7a), and what a page on plain http shows
// instead of a password field or the pairing code (L6), what it says is true there (L11), and what this computer's page says
// while phone access is on, and what Check again answers (L12). The components and their hooks are the real ones; the
// page's lock is a stand-in, which says what the test gives it and does nothing, or the real one against the harness's
// fake server.

afterEach(resetAuthHarness);

// The tests have no `isSecureContext`, which counts as a secure context; a test that sets it gets it put back after.
const secureBefore = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
afterEach(() => {
  if (secureBefore === undefined) Reflect.deleteProperty(globalThis, 'isSecureContext');
  else Object.defineProperty(globalThis, 'isSecureContext', secureBefore);
  Reflect.deleteProperty(globalThis, 'location');
});

/** The page's own port, as `location.port` gives it, until the test ends (the tests have no `location`). */
const pageAt = (port: string) => Object.defineProperty(globalThis, 'location', { value: { port }, configurable: true });

const { AuthGate } = await import('./AuthGate.tsx');
const { checkAgain, checkStep, lockNotice, MacOnlyStatus } = await import('./LockScreen.tsx');
const { Sidebar } = await import('./Sidebar.tsx');
const { BridgeSection } = await import('./settings/BridgeSection.tsx');
const { DisableForm, SecuritySection } = await import('./settings/SecuritySection.tsx');

const open = (lockAfter: LockAfter = '30m'): AuthStatus => ({ enabled: true, unlocked: true, lockAfter, fileVault: 'on' });
const shut: AuthStatus = { enabled: true, unlocked: false };
const off: AuthStatus = { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'on' };

/** A page's lock that shows `view` and does nothing. */
function stubAuth(view: Partial<AuthView>): Auth {
  const snapshot: AuthView = { status: null, veiled: false, error: null, logoutOwed: false, ...view };
  const nothing = async () => {};
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => 'read',
    lock() {},
    veil() {},
    login: nothing,
    loginWithPasskey: nothing,
    lockNow: nothing,
    enable: nothing,
    changePassword: nothing,
    setLockAfter: nothing,
    disable: nothing,
    dispose() {},
  };
}

const render = (node: ReactNode) =>
  renderToString(createElement(QueryClientProvider, { client: createQueryClient(createToasts()) }, node));

/** What stands for the library: the app the gate keeps or lets through. */
const LIBRARY = 'library-sentinel';
const gateOf = (auth: Auth) => render(createElement(AuthGate, { auth, children: createElement('p', null, LIBRARY) }));
const gate = (view: Partial<AuthView>) => gateOf(stubAuth(view));

/** A component inside the gate, as the app has it: the lock given by context, in a router. */
const inside = (status: AuthStatus, node: ReactNode) =>
  render(createElement(AuthContext, { value: stubAuth({ status }) }, createElement(MemoryRouter, null, node)));

test('locked out: the lock screen, and nothing of the library', () => {
  const html = gate({ status: shut });
  assert.match(html, /PostShelf is locked/);
  assert.doesNotMatch(html, new RegExp(LIBRARY));
});

test('before the first answer: the logo alone', () => {
  const html = gate({ status: null });
  assert.match(html, /<svg viewBox="0 0 64 64"/);
  assert.doesNotMatch(html, />[^<]+</, 'no text at all: no library, no lock screen, no error');
});

test('open: the library, with no lock screen and no veil', () => {
  const html = gate({ status: open() });
  assert.match(html, new RegExp(`<p>${LIBRARY}</p>`));
  assert.doesNotMatch(html, /PostShelf is locked|inert|invisible|fixed inset-0/);
});

test('veiled: the library stays mounted under the veil, inert and invisible', () => {
  const html = gate({ status: open(), veiled: true });
  assert.match(html, new RegExp(`<div class="contents invisible" inert=""><p>${LIBRARY}</p></div>`));
  assert.match(html, /<div class="fixed inset-0 z-\[1000\][^"]*"><div[^>]*><svg viewBox="0 0 64 64"/, 'the veil, over it');
});

test('the lock screen says when the server cannot be reached, with Try again, and ties the password to it (A14f)', () => {
  const html = gate({ status: shut, error: 'Cannot reach the dashboard server. Is it running?' });
  assert.match(html, /PostShelf is locked/);
  assert.match(html, /<p id="lock-unreachable"[^>]*>Cannot reach the dashboard server\. Is it running\?<\/p>/);
  assert.match(html, /Try again<\/button>/);
  assert.match(html, /<input[^>]*aria-describedby="lock-unreachable"/);
  assert.doesNotMatch(gate({ status: shut }), /Try again|Cannot reach/, 'and only then');
});

test('the lock screen says the server cannot be reached only until a login is tried: one on its way, or answered, says how it went itself', () => {
  const error = 'Cannot reach the dashboard server. Is it running?';
  assert.equal(lockNotice({ logoutOwed: false, error }, 'idle'), 'unreachable');
  for (const login of ['pending', 'error', 'success'] as const) {
    assert.equal(lockNotice({ logoutOwed: false, error }, login), null, login);
  }
  assert.equal(lockNotice({ logoutOwed: false, error: null }, 'idle'), null);
  for (const login of ['idle', 'pending', 'error', 'success'] as const) {
    assert.equal(lockNotice({ logoutOwed: true, error }, login), 'owed', `the owed logout, whatever the login (${login})`);
  }
});

test('once the server has answered a login, the lock screen no longer says it cannot be reached, not even while the next one is on its way', async () => {
  const { auth } = await started();
  auth.veil();
  unreachable();
  await auth.refresh();
  assert.match(gateOf(auth), /id="lock-unreachable"/, 'locked under the veil (A14f): the server could not be reached');
  await assert.rejects(auth.login('my own long passphrase'), { code: 'NETWORK' });
  const error = 'Cannot reach the dashboard server. Is it running?';
  assert.equal(auth.getSnapshot().error, error, 'a login that cannot reach it either keeps it');

  const server = fakeServer();
  const wrong = auth.login('not the one');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(wrong, { code: 'BAD_PASSWORD' });
  assert.equal(auth.getSnapshot().error, null, 'the server answered: it can be reached');
  const next = auth.login('my own long passphrase'); // Unlock again: the form has no answer to show yet
  assert.doesNotMatch(gateOf(auth), /lock-unreachable|Cannot reach/);
  await flush();
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(next, { code: 'BAD_PASSWORD' });
});

test('the sidebar has Lock while the lock is on, and only then', () => {
  assert.match(inside(open(), createElement(Sidebar)), /<\/svg>Lock<\/button>/);
  assert.doesNotMatch(inside(off, createElement(Sidebar)), /Lock<\/button>/);
});

test('Lock after: each option says only what the server enforces, and the first two say when else it locks (A7a)', () => {
  const settings = (lockAfter: LockAfter) => inside(open(lockAfter), createElement(SecuritySection));
  const options = [...settings('30m').matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((match) => match[1]);
  assert.deepEqual(options, ['30 minutes idle', '8 hours idle', '30 days on this browser']);
  const note =
    'It also locks when the browser closes, unless the browser reopens your last session, and after 12 hours at most.';
  for (const lockAfter of ['30m', '8h'] as const) {
    const html = settings(lockAfter);
    assert.match(html, /<select[^>]*aria-describedby="lock-after-note"/, lockAfter);
    assert.match(html, new RegExp(`<p id="lock-after-note"[^>]*>${note.replaceAll('.', '\\.')}</p>`), lockAfter);
  }
  const html = settings('30d');
  assert.doesNotMatch(html, /lock-after-note|It also locks/, '30 days: the cookie outlives the browser');
});

test('Settings says what the browser history keeps now that posts open at their id (A19), and what a saved password does (A1a)', () => {
  const sentences =
    'Nor does it clear this browser&#x27;s history, which keeps the searches and views you opened, the Instagram pages ' +
    'you opened from here, and the post codes of pages visited before this update or opened from an old link or ' +
    'bookmark. If you let this browser save the password, anyone using this browser can unlock the dashboard with it.';
  for (const status of [open(), off]) {
    const html = inside(status, createElement(SecuritySection));
    assert.ok(html.includes(sentences), html);
    assert.doesNotMatch(html, /addresses of the posts/);
  }
});

/**
 * What a page on plain http at a network address (a phone over Wi-Fi) says instead, word for word (L6, L11). Where the
 * lock and the pairing are, it names this computer's own address at the page's port (L13): its `.local` and Wi-Fi addresses
 * are plain http too.
 */
const ON_THE_MAC = {
  lockScreen: (port: string) =>
    `The password lock opens only on the computer this dashboard runs on, at http://127.0.0.1:${port}. To use it from this ` +
    'device, turn the lock off in Settings there.',
  settings: (port: string) =>
    `The password lock can be turned on, off or changed only on the computer this dashboard runs on, at http://127.0.0.1:${port}.`,
  pairing: (port: string) => `Pair PostShelf Bridge on the computer this dashboard runs on, at http://127.0.0.1:${port}.`,
  lockOff:
    'The password lock is off, so anyone on this network can open the dashboard and see and change your library.',
  pasteStep: (port: string) => `paste the code from Settings at http://127.0.0.1:${port} on the computer this dashboard runs on`,
};

test('on plain http, the lock screen has no password field and no Unlock, and says where the lock opens (L6, L13)', () => {
  globalThis.isSecureContext = false;
  for (const port of ['4317', '4400']) {
    pageAt(port);
    assert.ok(gate({ status: shut }).includes(ON_THE_MAC.lockScreen(port)), `at the page's own port, ${port}`);
  }
  const html = gate({ status: shut });
  assert.match(html, /<svg viewBox="0 0 64 64"/, 'the logo');
  assert.match(html, /<h1[^>]*>PostShelf is locked<\/h1>/);
  assert.doesNotMatch(html, /<form|<input|type="password"|Unlock|password:reset/);

  globalThis.isSecureContext = true;
  const mac = gate({ status: shut });
  assert.match(mac, /<form/);
  assert.match(mac, /<input[^>]*type="password"/);
  assert.match(mac, /Unlock<\/button>/);
  assert.ok(!mac.includes('http://127.0.0.1'), 'on this computer, as before');
});

test('on plain http, Settings offers no switch, Lock after or Change password, and says where the lock is changed (L6, L13)', () => {
  const settings = (status: AuthStatus) => inside(status, createElement(SecuritySection));
  globalThis.isSecureContext = false;
  pageAt('4400');
  for (const status of [open(), off]) {
    const html = settings(status);
    const lock = status.enabled ? 'lock on' : 'lock off';
    assert.ok(html.includes(ON_THE_MAC.settings('4400')), `${lock}: ${html}`);
    assert.doesNotMatch(html, /role="switch"|Require a password/, `${lock}: no switch`);
    assert.doesNotMatch(html, /Lock after|id="lock-after"|<select/, `${lock}: no Lock after`);
    assert.doesNotMatch(html, /Change password/, `${lock}: no Change password`);
    assert.doesNotMatch(html, /<input|type="password"/, `${lock}: no password field`);
    assert.match(html, /The lock keeps your library from anyone who can reach the dashboard/, `${lock}: A1 stays`);
    assert.ok(html.includes('Disk encryption (FileVault): On'), `${lock}: the FileVault line stays`);
  }
  assert.match(settings(open()), /Lock now<\/button>/, 'Lock now asks for no password: it stays');

  globalThis.isSecureContext = true;
  for (const status of [open(), off]) {
    const html = settings(status);
    assert.match(html, /role="switch"/, 'on this computer, as before');
    assert.ok(!html.includes('http://127.0.0.1'));
  }
  const on = settings(open());
  assert.match(on, /<select[^>]*id="lock-after"/);
  assert.match(on, /Change password<\/button>/);
  assert.match(on, /Lock now<\/button>/, 'and Lock now, as before');
});

test('on plain http with the lock off, Settings says anyone on this network can open the library; on this computer, as before (L11)', () => {
  const onThisMac = 'Anyone who can open this page on this computer can see your library.';
  globalThis.isSecureContext = false;
  const phone = inside(off, createElement(SecuritySection));
  assert.ok(phone.includes(ON_THE_MAC.lockOff), phone);
  assert.ok(!phone.includes(onThisMac), 'the page is not on this computer');

  globalThis.isSecureContext = true;
  const mac = inside(off, createElement(SecuritySection));
  assert.ok(mac.includes(onThisMac), mac);
  assert.ok(!mac.includes(ON_THE_MAC.lockOff));
});

test('on this computer with phone access on, Settings says anyone on this network can open the library, and so does turning it off, tied to Turn off lock (L12)', () => {
  const settings = (status: AuthStatus) => inside(status, createElement(SecuritySection));
  const card = {
    onThisMac: 'Anyone who can open this page on this computer can see your library.',
    phoneAccess:
      'The password lock is off and phone access is on, so anyone on this network can open the dashboard and see and ' +
      'change your library.',
  };
  globalThis.isSecureContext = true;
  const mac = settings({ ...off, phoneAccess: true });
  assert.ok(mac.includes(card.phoneAccess), mac);
  assert.ok(!mac.includes(card.onThisMac));
  const macOnly = settings(off);
  assert.ok(macOnly.includes(card.onThisMac), 'phone access off: as before');
  assert.ok(!macOnly.includes(card.phoneAccess));

  const disable = (status: AuthStatus) => inside(status, createElement(DisableForm, { onDone() {}, onCancel() {} }));
  const turningOff = {
    onThisMac: 'Turning the lock off lets anyone who can open this page on this computer see your library.',
    phoneAccess:
      'Phone access is on, so turning the lock off lets anyone on this network open the dashboard and see and change ' +
      'your library.',
  };
  const shared = disable({ ...open(), phoneAccess: true });
  assert.ok(shared.includes(turningOff.phoneAccess), shared);
  assert.ok(!shared.includes(turningOff.onThisMac));
  const warning = /<p id="([^"]+)"[^>]*>Phone access is on, so turning the lock off/.exec(shared)?.[1];
  assert.ok(warning, 'a warning, which has an id');
  const tied = new RegExp(`<button type="submit"[^>]*aria-describedby="${warning}"[^>]*>Turn off lock</button>`);
  assert.match(shared, tied, 'Turn off lock is tied to it');
  const local = disable(open());
  assert.ok(local.includes(turningOff.onThisMac), 'phone access off: as before');
  assert.doesNotMatch(local, /aria-describedby="[^"]*"[^>]*>Turn off lock/, 'with nothing to tie it to');

  globalThis.isSecureContext = false;
  const phone = settings({ ...off, phoneAccess: true });
  assert.ok(phone.includes(ON_THE_MAC.lockOff), 'a page on plain http keeps its own sentence (L11)');
  assert.ok(!phone.includes(card.phoneAccess));
});

test('on plain http, the lock screen can check again, says when the server cannot be reached, and asks for no password (L11, A14f)', async () => {
  globalThis.isSecureContext = false;
  const error = 'Cannot reach the dashboard server. Is it running?';
  const quiet = gate({ status: shut });
  assert.match(quiet, /<div role="status" class="sr-only"><\/div>/, 'the status region, always there, empty until needed');
  const out = gate({ status: shut, error });
  assert.match(out, /<div role="status"[^>]*><p[^>]*>Cannot reach the dashboard server\. Is it running\?<\/p><\/div>/);
  assert.doesNotMatch(out, /role="status"[^>]*sr-only/, 'seen, not only heard');
  for (const html of [quiet, out]) {
    assert.match(html, /<button type="button"[^>]*>Check again<\/button>/, 'always offered');
    assert.doesNotMatch(html, /<form|<input|type="password"|Unlock/);
  }

  let reads = 0;
  const auth: Auth = {
    ...stubAuth({ status: shut }),
    refresh: async () => {
      reads += 1;
      return 'read';
    },
  };
  gateOf(auth);
  assert.equal(reads, 0, 'showing the screen reads nothing');
  const checked = checkAgain(auth);
  assert.equal(reads, 1, 'Check again reads the status again: the lock may have just been turned off on the computer');
  await checked;
});

/** What Check again says when the page stays locked out, word for word (L12). */
const STILL = {
  unreachable: "Still can't reach the server.",
  on: 'The password lock is still on. Turn it off in Settings on the computer, then check again.',
};

test('on plain http, Check again always answers: the server still out of reach, or the lock still on (L12)', async () => {
  const error = 'Cannot reach the dashboard server. Is it running?';
  /** A lock that shows `before`, and `after` once its read has ended as `outcome`. */
  const reading = (outcome: ReadOutcome, before: Partial<AuthView>, after: Partial<AuthView> = {}): Auth => {
    const stub = stubAuth(before);
    let view = stub.getSnapshot();
    const refresh = async () => {
      view = { ...view, ...after };
      return outcome;
    };
    return { ...stub, getSnapshot: () => view, refresh };
  };
  assert.equal(await checkAgain(reading('failed', { status: shut, error })), STILL.unreachable, 'the error is shown');
  assert.equal(await checkAgain(reading('failed', { status: shut }, { error })), null, 'a first failure: its error says it');
  assert.equal(await checkAgain(reading('read', { status: shut, error }, { error: null })), STILL.on);
  assert.equal(await checkAgain(reading('read', { status: shut }, { status: off })), null, 'the page opens');
  assert.equal(await checkAgain(reading('stale', { status: shut })), null, 'a newer read decides');
  // The same with the page's real lock, against a server that answers locked out, then cannot be reached.
  const { auth: real, server } = await started(shut);
  const still = checkAgain(real);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await still, STILL.on);
  unreachable();
  assert.equal(await checkAgain(real), null, 'a first failure');
  assert.equal(real.getSnapshot().error, error, 'which its error says');
  assert.equal(await checkAgain(real), STILL.unreachable);

  // Said in the status region, seen and announced, in place of what was there.
  const view = stubAuth({ status: shut, error }).getSnapshot();
  const region = (answer: Answer | null, shown = view) => render(createElement(MacOnlyStatus, { view: shown, answer }));
  for (const text of [STILL.unreachable, STILL.on]) {
    const html = region({ text, view, press: 1 });
    const said = text.replace("'", '&#x27;').replaceAll('.', '\\.');
    assert.match(html, new RegExp(`^<div role="status"[^>]*><p[^>]*>${said}</p></div>$`), html);
    assert.doesNotMatch(html, /sr-only|Cannot reach/);
  }
  // While the next press runs, what the region says stays, seen: the page does not move under the finger.
  const answered = { checking: false, answer: { text: STILL.on, view, press: 1 } };
  const running = checkStep(answered, 'checking');
  assert.deepEqual(running, { checking: true, answer: answered.answer });
  assert.equal(region(running.answer), region(answered.answer), 'the last answer stays while the next press runs');
  const first = checkStep({ checking: false, answer: null }, 'checking');
  const visible = /^<div role="status" class="text-center text-sm"><p[^>]*>Cannot reach the dashboard/;
  assert.match(region(first.answer), visible, 'and so does the error while the first press runs');
  // An answer that repeats the last one is a new paragraph, keyed by its press, so it is announced again.
  const paragraph = (answer: Answer | null) => MacOnlyStatus({ view, answer }).props.children;
  const [again, more] = [2, 3].map((press) => paragraph({ text: STILL.unreachable, view, press }));
  assert.equal(renderToString(again), renderToString(more), 'the same words');
  assert.notEqual(again.key, more.key, 'in a new node');
  assert.ok(![again.key, more.key].includes(paragraph(null).key), 'and not the node of the error');
  const later = { ...view }; // what a later read left
  const stale = region({ text: STILL.on, view, press: 1 }, later);
  assert.match(stale, /<p[^>]*>Cannot reach the dashboard server/, 'only for its read');
});

test('on plain http, the lock screen heading can take the focus, described by where the lock opens (L11)', () => {
  globalThis.isSecureContext = false;
  pageAt('4317');
  const html = gate({ status: shut });
  const heading = /<h1([^>]*)>PostShelf is locked<\/h1>/.exec(html);
  assert.ok(heading, html);
  assert.match(heading[1], /tabindex="-1"/);
  const describedBy = /aria-describedby="([^"]+)"/.exec(heading[1])?.[1];
  assert.ok(describedBy, heading[1]);
  assert.equal(new RegExp(`<p id="${describedBy}"[^>]*>([^<]*)</p>`).exec(html)?.[1], ON_THE_MAC.lockScreen('4317'));
});

/**
 * Settings' Connect Instagram, with `cached` as the pairing code the page already holds, and `bridge` its status, on a
 * page at `port`.
 */
function bridgeSection(cached: string, bridge?: BridgeState, port = '4317'): string {
  const qc = createQueryClient(createToasts());
  qc.setQueryData(instagramKeys.pairing, { code: cached });
  // The section shows the port the page came from.
  Object.defineProperty(globalThis, 'window', { value: { location: { port } }, configurable: true });
  pageAt(port);
  try {
    return renderToString(createElement(QueryClientProvider, { client: qc }, createElement(BridgeSection, { bridge })));
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    qc.clear();
  }
}

test('on plain http, Settings says to pair PostShelf Bridge on the computer, and shows no pairing code, not even one it holds (L6)', () => {
  globalThis.isSecureContext = false;
  const html = bridgeSection('482 913');
  assert.ok(html.includes(ON_THE_MAC.pairing('4317')), html);
  assert.doesNotMatch(html, /482 913|pairing code|New code/i);

  globalThis.isSecureContext = true;
  const mac = bridgeSection('482 913');
  assert.match(mac, />482 913<\/code>/, 'on this computer, as before');
  assert.ok(!mac.includes('http://127.0.0.1'));
});

test('on plain http, the PostShelf Bridge steps point at the computer for the code, and the extension line says only that it is not paired (L11)', () => {
  const notPaired: BridgeState = {
    paired: false,
    connected: false,
    tabReady: false,
    extensionVersion: null,
    igUserId: null,
    boundAccount: null,
    userAgent: null,
  };
  // React marks where one text ends and the next begins; the step reads as one sentence without the marks.
  const section = (port?: string) => bridgeSection('482 913', notPaired, port).replaceAll('<!-- -->', '');
  const step = (paste: string) =>
    `<code dir="ltr"[^>]*>4317</code>, ${paste.replaceAll('.', '\\.')}, and press <strong>Pair</strong>\\.</li>`;
  globalThis.isSecureContext = false;
  // From the dev server (5173) PostShelf Bridge still takes the API's port, and Settings is at the page's own.
  assert.match(section('5173'), new RegExp(step(ON_THE_MAC.pasteStep('5173'))));
  const phone = section();
  assert.match(phone, new RegExp(step(ON_THE_MAC.pasteStep('4317'))), phone);
  assert.doesNotMatch(phone, /paste the code below/);
  assert.match(phone, /<span dir="auto"[^>]*>Not paired yet\.<\/span>/);
  assert.doesNotMatch(phone, /Paste the code and the port/, 'no paste instruction: the code is on the computer');
  assert.ok(phone.includes(ON_THE_MAC.pairing('4317')), 'and L6 says where to pair it');

  globalThis.isSecureContext = true;
  const mac = section();
  assert.match(mac, new RegExp(step('paste the code below')), 'on this computer, as before');
  const line = 'Not paired yet. Paste the code and the port into PostShelf Bridge, then press Pair.';
  assert.match(mac, new RegExp(`<span dir="auto"[^>]*>${line.replaceAll('.', '\\.')}</span>`));
  assert.ok(!mac.includes('http://127.0.0.1'));
});

test('on plain http, the page never asks for the pairing code, so nothing is refused; on this computer it is read as before (L6, L5)', async () => {
  const server = fakeServer();
  const toasts = createToasts();
  const qc = createQueryClient(toasts);
  const watch = () => {
    const observer = new QueryObserver(qc, pairingCodeOptions());
    return { observer, stop: observer.subscribe(() => {}) };
  };
  try {
    globalThis.isSecureContext = false;
    const phone = watch();
    await flush();
    assert.deepEqual(server.log(), [], 'no request to /api/instagram/pairing');
    assert.equal(phone.observer.getCurrentResult().isError, false, 'no 403, no error');
    assert.deepEqual(toasts.getSnapshot(), [], 'no error toast');
    phone.stop();

    globalThis.isSecureContext = true;
    const mac = watch();
    await flush();
    server.waiting('GET', '/api/instagram/pairing').respond(200, { code: '482 913' });
    await flush();
    assert.deepEqual(mac.observer.getCurrentResult().data, { code: '482 913' });
    mac.stop();
  } finally {
    qc.clear();
  }
});
