import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import { createAuth } from './auth.ts';
import type { AuthView } from './auth.ts';
import { BAD_PASSWORD, fakeClock, memoryStorage, newTab, open, resetAuthHarness, shut, started, thenStatus, unreachable } from './authHarness.ts';
import { fakeServer, flush } from './testHarness.ts';

// The logout that Lock now owes while the server cannot be reached. Every tab of the browser shares the session
// cookie, so every tab shares the debt: none may open on the session Lock now was meant to end, and none may end the
// session a login has just made.

afterEach(resetAuthHarness);

test('a new tab of the browser owes the logout too: it sends it before any status read, and opens nothing while it fails', async () => {
  const browser = memoryStorage();
  const first = await started(open({ lockAfter: '30d' }), { browser });
  unreachable();
  await first.auth.lockNow();

  // The server is back, its session for this browser still live, and someone opens the dashboard in a new tab.
  const server = fakeServer();
  const tab = newTab({ browser });
  const opening = tab.auth.refresh();
  assert.equal(tab.auth.getSnapshot().status?.unlocked, false, 'the lock screen at once');
  await flush();
  assert.deepEqual(server.log(), ['POST /api/auth/logout'], 'the logout before any status read');
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await opening;
  assert.deepEqual(server.log(), ['POST /api/auth/logout'], 'and while it fails, nothing is read that could open the page');
  assert.equal(tab.auth.getSnapshot().status?.unlocked, false);
  assert.equal(tab.auth.getSnapshot().logoutOwed, true);

  // Its own retry gets through: then the status is read, and no tab owes anything any more.
  tab.clock.pass();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await flush();
  assert.deepEqual(tab.auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.equal(browser.items.size, 0);
  assert.equal(first.auth.getSnapshot().logoutOwed, false, 'the tab that pressed Lock now hears it');
  assert.deepEqual(first.clock.waits(), [], 'and stops trying');
});

test('a tab already open locks, and forgets its library, the moment another tab presses Lock now', async () => {
  const browser = memoryStorage();
  const pressed = await started(open(), { browser });
  const other = await started(open(), { browser, server: pressed.server });
  const lockNow = pressed.auth.lockNow();
  assert.ok(other.forgotten(), 'before the server has answered');
  assert.equal(other.forgets(), 1);
  assert.equal(other.auth.getSnapshot().status?.unlocked, false);
  await flush();
  assert.deepEqual(pressed.server.pending(), ['POST /api/auth/logout'], 'one logout: the other tab waits a while first');
  pressed.server.waiting('POST', '/api/auth/logout').respond(204);
  await lockNow;
  assert.deepEqual(other.clock.waits(), [], 'it got through: the other tab has nothing left to try');
  assert.equal(other.auth.getSnapshot().status?.unlocked, false, 'and stays locked');
});

test('an owed logout is tried again on its own, waiting longer each time, at once when the network is back, and no status is read until it gets through', async () => {
  const browser = memoryStorage();
  const { server, auth, clock, win } = await started(open(), { browser });
  const statusReads = () => server.log().filter((r) => r === 'GET /api/auth/status').length;
  const lockNow = auth.lockNow();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await lockNow;
  assert.equal(auth.getSnapshot().logoutOwed, true);

  // Nobody touches the page.
  const waits: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    waits.push(...clock.waits());
    clock.pass();
    await flush();
    server.waiting('POST', '/api/auth/logout').respond(502, {});
    await flush();
  }
  assert.deepEqual(waits, [5_000, 10_000, 20_000, 30_000, 30_000]);
  assert.deepEqual(clock.waits(), [30_000]);
  assert.equal(statusReads(), 1, 'only the first, before Lock now');
  assert.equal(auth.getSnapshot().status?.unlocked, false);

  // The network comes back: tried at once, and the next wait is short again.
  win.dispatchEvent(new Event('online'));
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await flush();
  assert.deepEqual(clock.waits(), [5_000]);

  // The server is back: the next try gets through, and only then is the status read.
  clock.pass();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await flush();
  assert.deepEqual(auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.deepEqual(clock.waits(), [], 'nothing more to try');
  assert.equal(browser.items.size, 0);
});

test('a login in another tab holds the owed logout back, so the session it makes is never ended; a wrong one does not', async () => {
  const browser = memoryStorage();
  const pressed = await started(open(), { browser });
  unreachable();
  await pressed.auth.lockNow();
  const server = fakeServer();

  // The owner opens a new tab, whose logout fails too, and types the password there.
  const typing = newTab({ browser });
  const opening = typing.auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await opening;
  const wrong = typing.auth.login('not the one');
  await flush();
  pressed.clock.pass(); // the first tab's wait is over meanwhile
  const third = newTab({ browser });
  void third.auth.refresh(); // and a third tab opens: the old session is still live, so it must read nothing
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login'], 'no logout, and no status read, while the login is under way');
  assert.equal(third.auth.getSnapshot().status?.unlocked, false);
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(wrong, { code: 'BAD_PASSWORD' });
  assert.ok(browser.items.size > 0, 'a wrong password settles nothing: the logout is still owed');
  pressed.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/logout'], 'and it goes out again once the login is over');
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await flush();

  const right = typing.auth.login('my own long passphrase');
  await flush();
  for (const tab of [pressed, third]) tab.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login']);
  server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(server, right, open());
  assert.equal(typing.auth.getSnapshot().status?.unlocked, true);
  assert.equal(browser.items.size, 0, 'nothing owed, and no login under way');
  for (const tab of [pressed, typing, third]) tab.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), [], 'no tab ends the new session afterwards');
  assert.equal(pressed.auth.getSnapshot().logoutOwed, false);
});

test('a login whose tab closed before it was answered holds the logout back for 30 seconds only', async () => {
  let time = 1_800_000_000_000;
  const browser = memoryStorage();
  const pressed = await started(open(), { browser, now: () => time });
  unreachable();
  await pressed.auth.lockNow();
  const server = fakeServer();
  void newTab({ browser, now: () => time }).auth.login('my own long passphrase'); // never answered: the tab closed
  pressed.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login']);
  time += 29_999;
  pressed.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login'], '29 999 ms on, it still holds');
  time += 1;
  pressed.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login', 'POST /api/auth/logout'], '30 000 ms on, it does not');
});

test("a login that ends removes its own mark only: another tab's login, begun meanwhile, still holds the logout back", async () => {
  let time = 1_800_000_000_000;
  const browser = memoryStorage();
  const pressed = await started(open(), { browser, now: () => time });
  unreachable();
  await pressed.auth.lockNow();
  const server = fakeServer();
  const wrong = newTab({ browser, now: () => time }).auth.login('not the one');
  time += 1_000;
  void newTab({ browser, now: () => time }).auth.login('my own long passphrase'); // its mark replaces the first's
  await flush();
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD); // the first login
  await assert.rejects(wrong, { code: 'BAD_PASSWORD' });
  pressed.clock.pass();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/login'], 'no logout that could end the session the second makes');
});

test('a tab that heard another tab press Lock now tries the logout on its own clock, even once that tab has closed', async () => {
  const browser = memoryStorage();
  const pressed = await started(open(), { browser });
  const heard = await started(open(), { browser, server: pressed.server });
  unreachable();
  await pressed.auth.lockNow();
  assert.equal(pressed.auth.getSnapshot().logoutOwed, true);
  pressed.auth.dispose(); // the tab closes, its own retries with it
  assert.equal(heard.auth.getSnapshot().status?.unlocked, false);

  // The server is back, and nobody touches the tab that heard it.
  const server = fakeServer();
  heard.clock.pass();
  await flush();
  assert.deepEqual(server.log(), ['POST /api/auth/logout'], 'its own logout, before any status read');
  server.waiting('POST', '/api/auth/logout').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await flush();
  assert.deepEqual(heard.auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.equal(browser.items.size, 0, 'settled for the whole browser');
});

test("Try again says how it ended: failed while the logout cannot get through, neither while another tab's login holds it back, read once it got through", async () => {
  const browser = memoryStorage();
  const { server, auth } = await started(open(), { browser });
  const lockNow = auth.lockNow();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await lockNow;

  const failed = auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  assert.equal(await failed, 'failed', 'the lock screen then says it still cannot reach the server');
  assert.equal(auth.getSnapshot().logoutOwed, true);

  const wrong = newTab({ browser }).auth.login('not the one');
  assert.equal(await auth.refresh(), 'stale', 'nothing was sent, so nothing failed');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(wrong, { code: 'BAD_PASSWORD' });

  const settled = auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await settled, 'read');
  assert.equal(auth.getSnapshot().logoutOwed, false);
});

test('once the owed logout is settled, here, in another tab or by a login, the error of the failed tries goes with it', async () => {
  type Tab = Awaited<ReturnType<typeof started>> & { browser: ReturnType<typeof memoryStorage> };
  const settles: [string, (tab: Tab) => Promise<void>][] = [
    [
      'its own retry gets through',
      async ({ server, auth }) => {
        const back = auth.refresh();
        await flush();
        server.waiting('POST', '/api/auth/logout').respond(204);
        await thenStatus(server, back, shut);
      },
    ],
    [
      "another tab's logout gets through",
      async ({ server, browser }) => {
        const back = newTab({ browser }).auth.refresh();
        await flush();
        server.waiting('POST', '/api/auth/logout').respond(204);
        await thenStatus(server, back, shut);
      },
    ],
    [
      'a login',
      async ({ server, auth }) => {
        const login = auth.login('my own long passphrase');
        await flush();
        server.waiting('POST', '/api/auth/login').respond(204);
        await thenStatus(server, login, open());
      },
    ],
  ];
  for (const [how, settle] of settles) {
    const browser = memoryStorage();
    const tab = await started(open(), { browser });
    const lockNow = tab.auth.lockNow();
    await flush();
    tab.server.waiting('POST', '/api/auth/logout').respond(502, {});
    await lockNow;
    const tryAgain = tab.auth.refresh();
    await flush();
    tab.server.waiting('POST', '/api/auth/logout').respond(502, {});
    assert.equal(await tryAgain, 'failed');
    const { logoutOwed, error } = tab.auth.getSnapshot();
    assert.deepEqual([logoutOwed, error], [true, 'Cannot reach the dashboard server. Is it running?'], how);
    const views: AuthView[] = [];
    tab.auth.subscribe(() => views.push(tab.auth.getSnapshot()));
    await settle({ ...tab, browser });
    assert.equal(tab.auth.getSnapshot().logoutOwed, false, how);
    assert.deepEqual(
      views.filter((view) => !view.logoutOwed && view.error !== null),
      [],
      `${how}: the server has answered, so the lock screen never says it cannot be reached`,
    );
  }
});

test('with the storage blocked, the page that pressed Lock now still owes the logout for as long as it lives', async () => {
  const server = fakeServer();
  const clock = fakeClock();
  const auth = createAuth(createQueryClient(createToasts()), {
    storage: () => {
      throw new Error('storage is blocked');
    },
    win: null,
    later: clock.later,
    hidden: () => false,
  });
  try {
    await thenStatus(server, auth.refresh(), open());
    const lockNow = auth.lockNow();
    await flush();
    server.waiting('POST', '/api/auth/logout').respond(502, {});
    await lockNow;
    const back = auth.refresh();
    await flush();
    assert.deepEqual(server.pending(), ['POST /api/auth/logout'], 'the logout first, no status read');
    server.waiting('POST', '/api/auth/logout').respond(204);
    await thenStatus(server, back, shut);
    assert.equal(auth.getSnapshot().logoutOwed, false);
    assert.deepEqual(clock.waits(), []);
  } finally {
    auth.dispose();
  }
});

test("by default the debt is kept in the browser's localStorage, which every tab shares, and heard on the window", async () => {
  const browser = memoryStorage();
  const { win, storage } = browser.tab();
  const session = memoryStorage();
  const page = globalThis as { window?: unknown };
  page.window = Object.assign(win, { localStorage: storage(), sessionStorage: session.tab().storage() });
  const auth = createAuth(createQueryClient(createToasts()));
  try {
    const server = fakeServer();
    await thenStatus(server, auth.refresh(), open());
    // Lock now in another tab: this page hears it on its window, and locks.
    const other = await started(open(), { browser, server });
    void other.auth.lockNow();
    assert.equal(auth.getSnapshot().status?.unlocked, false);
    assert.equal(session.items.size, 0, "not in the one tab's sessionStorage");
    // And its own Lock now is kept there too.
    browser.items.clear();
    void auth.lockNow();
    assert.ok(browser.items.size > 0);
  } finally {
    auth.dispose();
    delete page.window;
  }
});
