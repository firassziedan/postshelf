import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { SESSION_NOT_KEPT } from './auth.ts';
import type { Auth } from './auth.ts';
import {
  BAD_PASSWORD,
  LOCKED,
  memoryStorage,
  newTab,
  off,
  open,
  resetAuthHarness,
  shut,
  started,
  thenStatus,
  unreachable,
} from './authHarness.ts';
import { AuthContext, useChangePassword, useDisableLock, useEnableLock, useLogin, useSetLockAfter } from './authHooks.ts';
import { queryKeys } from './keys.ts';
import { fakeServer, flush } from './testHarness.ts';

// The password lock's own requests (log in, Lock now, the Settings forms), on a client built the way the app builds
// it, against the harness's fake `fetch`.

afterEach(resetAuthHarness);

/** Answers every request still waiting with `status` and `body`, whatever it is. */
function answerAll(server: ReturnType<typeof fakeServer>, status: number, body: unknown) {
  for (const request of server.pending()) {
    const [method, path] = request.split(' ');
    server.waiting(method, path).respond(status, body);
  }
}

test('logging in: the password goes to the server, then the status is read again and opens the page', async () => {
  const { server, auth } = await started(shut);
  const login = auth.login('  my own phrase, with spaces  ');
  await flush();
  assert.deepEqual(server.bodies('POST', '/api/auth/login'), [{ password: '  my own phrase, with spaces  ' }], 'sent as typed');
  server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(server, login, open());
  assert.deepEqual(auth.getSnapshot(), { status: open(), veiled: false, error: null, logoutOwed: false });
});

test('a login refused for too many tries says until when; the lock turned off meanwhile just opens the page', async () => {
  const { server, auth } = await started(shut);
  const login = auth.login('guess');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(429, { error: 'Too many wrong tries. Try again later.', code: 'TOO_MANY_ATTEMPTS', retryAt: 1_800_000_000_000 });
  await assert.rejects(login, { status: 429, code: 'TOO_MANY_ATTEMPTS', retryAt: 1_800_000_000_000 });
  assert.deepEqual(server.pending(), []);

  const again = auth.login('anything');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(409, { error: 'The password lock is off.', code: 'NOT_ENABLED' });
  await thenStatus(server, again, { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'unknown' });
  assert.deepEqual(auth.getSnapshot().status, { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'unknown' });
});

test('a right password that still leaves the page locked says why, instead of nothing', async () => {
  const { server, auth } = await started(shut);
  // The browser refused the session cookie: the status read after the login still says locked.
  const notKept = auth.login('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await assert.rejects(notKept, { message: SESSION_NOT_KEPT });
  assert.equal(SESSION_NOT_KEPT, 'The password is right, but this browser did not keep the session.');

  // The status could not be read after the login.
  const unread = auth.login('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(502, {});
  await assert.rejects(unread, { message: 'Cannot reach the dashboard server. Is it running?' });
  assert.equal(auth.getSnapshot().status?.unlocked, false);
});

test('Lock now forgets everything at once, before the server has answered, then logs this browser out', async () => {
  const { server, auth, forgotten, forgets } = await started();
  const lockNow = auth.lockNow();
  assert.ok(forgotten(), 'nothing waits for the server');
  assert.equal(forgets(), 1);
  assert.deepEqual(auth.getSnapshot().status, shut);
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await lockNow;
  assert.deepEqual(auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.deepEqual(server.pending(), []);
});

test('a Lock now the server never heard keeps the page locked: an open status is never read until the logout gets through', async () => {
  const browser = memoryStorage();
  const { auth } = await started(open(), { browser });
  unreachable();
  await auth.lockNow();
  assert.deepEqual(auth.getSnapshot().status, shut);
  assert.equal(auth.getSnapshot().logoutOwed, true, 'the lock screen says the server was not told');
  assert.ok(browser.items.size > 0, 'and the browser remembers it, so a reload still owes the logout');

  // The server is back, and its session for this browser is still live. Coming back to the tab reads the status
  // again: the logout goes first, and while it fails nothing else is asked.
  const server = fakeServer();
  const back = auth.refresh();
  await flush();
  assert.deepEqual(server.log(), ['POST /api/auth/logout']);
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await back;
  assert.deepEqual(server.log(), ['POST /api/auth/logout'], 'no status read, so no answer of open can reopen the page');
  assert.equal(auth.getSnapshot().status?.unlocked, false);
  assert.equal(auth.getSnapshot().logoutOwed, true);

  // A reload of the tab: the new page owes the logout too, and reads the status only once it got through.
  const reloaded = newTab({ browser });
  const first = reloaded.auth.refresh();
  assert.equal(reloaded.auth.getSnapshot().status?.unlocked, false, 'locked from the start: the lock screen, not the app');
  await flush();
  assert.deepEqual(server.log().slice(1), ['POST /api/auth/logout']);
  server.waiting('POST', '/api/auth/logout').respond(204);
  await thenStatus(server, first, shut);
  assert.deepEqual(reloaded.auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.equal(browser.items.size, 0, 'nothing is owed any more');
  assert.equal(auth.getSnapshot().logoutOwed, false, 'in the tab that pressed Lock now either');
});

test('a return to the tab while Lock now is still logging out never reads an open status', async () => {
  const { server, auth } = await started(open());
  const lockNow = auth.lockNow();
  await flush();
  const back = auth.refresh(); // the owner switches tabs and back while the logout is slow
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/logout', 'POST /api/auth/logout'], 'the return sends the logout again, and reads no status');
  server.waiting('POST', '/api/auth/logout').respond(204);
  server.waiting('POST', '/api/auth/logout').respond(401, LOCKED);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await Promise.all([lockNow, back]);
  assert.equal(auth.getSnapshot().status?.unlocked, false);
});

test('the logout is owed from the moment Lock now is pressed: a reload while it is on its way sends it again first', async () => {
  const browser = memoryStorage();
  const { server, auth } = await started(open(), { browser });
  void auth.lockNow();
  assert.ok(browser.items.size > 0, 'owed before the request answers');
  const reloaded = newTab({ browser }); // the reload drops the request on its way
  void reloaded.auth.refresh();
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/logout', 'POST /api/auth/logout'], 'no status read');
});

test('a session that ended anyway (LOCKED) settles the owed logout; a login replaces it', async () => {
  const { auth } = await started();
  unreachable();
  await auth.lockNow();
  assert.equal(auth.getSnapshot().logoutOwed, true);
  const server = fakeServer();
  // The session ended meanwhile (idle): the logout is refused as LOCKED, which is as good as done.
  const back = auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(401, { error: 'The dashboard is locked.', code: 'LOCKED' });
  await thenStatus(server, back, shut);
  assert.equal(auth.getSnapshot().logoutOwed, false);

  const again = await started();
  unreachable();
  await again.auth.lockNow();
  const later = fakeServer();
  const login = again.auth.login('my own long passphrase');
  // While the login is on its way, coming back to the tab sends no logout: it could end the session the login makes.
  const meanwhile = again.auth.refresh();
  await flush();
  await meanwhile;
  assert.deepEqual(later.log(), ['POST /api/auth/login']);
  later.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(later, login, open());
  assert.deepEqual(later.log(), ['POST /api/auth/login', 'GET /api/auth/status'], 'the new session is not logged out');
  assert.deepEqual(again.auth.getSnapshot(), { status: open(), veiled: false, error: null, logoutOwed: false });
});

test('turning the lock on keeps this browser open, and the check after its event stream ends reads open', async () => {
  const { server, qc, auth } = await started({ enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'off' });
  const enable = auth.enable('my own long passphrase');
  await flush();
  assert.deepEqual(server.bodies('POST', '/api/auth/enable'), [{ newPassword: 'my own long passphrase' }]);
  server.waiting('POST', '/api/auth/enable').respond(204);
  await thenStatus(server, enable, open({ lockAfter: '30m', fileVault: 'off' }));
  assert.deepEqual(auth.getSnapshot().status, open({ lockAfter: '30m', fileVault: 'off' }));
  // The server ended every event stream (A13); the one the browser gave up on asks for the status again.
  await thenStatus(server, auth.refresh(), open({ lockAfter: '30m', fileVault: 'off' }));
  assert.ok(qc.getQueryData(queryKeys.counts), 'nothing forgotten');
});

test('the tab that turned the lock on is told so once the status after it has been read; a refused one is not', async () => {
  let told = 0;
  const { server, auth } = await started(off, { turnedOn: () => (told += 1) });
  const enable = auth.enable('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(204);
  await flush();
  assert.equal(told, 0, 'not before the status read, which can delete and count the note drafts (noteSessions.ts)');
  server.waiting('GET', '/api/auth/status').respond(200, open({ lockAfter: '30m', fileVault: 'off' }));
  await enable;
  assert.equal(told, 1);

  const refused = await started(off, { turnedOn: () => (told += 1) });
  const weak = refused.auth.enable('aaaaaaaaaaaaaaaa');
  await flush();
  refused.server.waiting('POST', '/api/auth/enable').respond(400, { error: 'Use more different characters.', code: 'WEAK_PASSWORD' });
  await assert.rejects(weak, { code: 'WEAK_PASSWORD' });
  assert.equal(told, 1, 'the lock is not on');
});

test('a new password, a new lock-after and turning the lock off each send what they need and read the status again', async () => {
  const { server, qc, auth } = await started();
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  assert.deepEqual(server.bodies('POST', '/api/auth/change'), [{ currentPassword: 'the old phrase here', newPassword: 'the new phrase here' }]);
  server.waiting('POST', '/api/auth/change').respond(204);
  await thenStatus(server, change, open());

  const lockAfter = auth.setLockAfter('the new phrase here', '30d');
  await flush();
  assert.deepEqual(server.log().at(-1), 'PUT /api/auth/lock-after');
  assert.deepEqual(server.bodies('PUT', '/api/auth/lock-after'), [{ currentPassword: 'the new phrase here', lockAfter: '30d' }]);
  server.waiting('PUT', '/api/auth/lock-after').respond(204);
  await thenStatus(server, lockAfter, open({ lockAfter: '30d' }));
  assert.equal(auth.getSnapshot().status?.lockAfter, '30d');

  const disable = auth.disable('the new phrase here');
  await flush();
  assert.deepEqual(server.bodies('POST', '/api/auth/disable'), [{ currentPassword: 'the new phrase here' }]);
  server.waiting('POST', '/api/auth/disable').respond(204);
  await thenStatus(server, disable, { enabled: false, unlocked: true, lockAfter: '30d', fileVault: 'on' });
  assert.equal(auth.getSnapshot().status?.enabled, false);
  assert.ok(qc.getQueryData(queryKeys.counts), 'none of them forgets the library');
});

test('a refusal that says the status here is out of date reads it again, and is still the answer', async () => {
  // Another browser turned the lock on: turning it on here is refused, and Settings shows it on.
  const { server, auth } = await started(off);
  const enable = auth.enable('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(409, { error: 'The password lock is already on.', code: 'ALREADY_ENABLED' });
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await assert.rejects(enable, { code: 'ALREADY_ENABLED' });
  assert.deepEqual(auth.getSnapshot().status, shut);

  // Another browser turned it off: a new password, a lock-after or turning it off here is refused, and it reads off.
  for (const run of [
    (a: Auth) => a.changePassword('the old phrase here', 'the new phrase here'),
    (a: Auth) => a.setLockAfter('the old phrase here', '30d'),
    (a: Auth) => a.disable('the old phrase here'),
  ]) {
    const { server: s, auth: a } = await started();
    const refused = run(a);
    await flush();
    answerAll(s, 409, { error: 'The password lock is off.', code: 'NOT_ENABLED' });
    await flush();
    s.waiting('GET', '/api/auth/status').respond(200, off);
    await assert.rejects(refused, { code: 'NOT_ENABLED' });
    assert.deepEqual(a.getSnapshot().status, off);
  }
});

/** The lock's mutation hooks, on `auth` and the client it was made with, as a component gets them. */
function hooksOf(auth: Auth, qc: QueryClient) {
  const hooks = {} as {
    login: ReturnType<typeof useLogin>;
    enable: ReturnType<typeof useEnableLock>;
    change: ReturnType<typeof useChangePassword>;
    lockAfter: ReturnType<typeof useSetLockAfter>;
    disable: ReturnType<typeof useDisableLock>;
  };
  function Probe() {
    hooks.login = useLogin();
    hooks.enable = useEnableLock();
    hooks.change = useChangePassword();
    hooks.lockAfter = useSetLockAfter();
    hooks.disable = useDisableLock();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(AuthContext, { value: auth }, createElement(Probe))));
  return hooks;
}

test('the forms show their refusals themselves: none of the lock mutations raises a toast', async () => {
  const locked = await started(shut);
  const login = hooksOf(locked.auth, locked.qc).login.mutateAsync('not the one');
  await flush();
  locked.server.waiting('POST', '/api/auth/login').respond(401, BAD_PASSWORD);
  await assert.rejects(login, { code: 'BAD_PASSWORD' });
  assert.deepEqual(locked.auth.getSnapshot().status, shut, 'a wrong password is no lock: nothing changes');

  const unlocked = await started();
  const hooks = hooksOf(unlocked.auth, unlocked.qc);
  const wrong = [
    hooks.change.mutateAsync({ currentPassword: 'not the one', newPassword: 'a brand new passphrase' }),
    hooks.lockAfter.mutateAsync({ currentPassword: 'not the one', lockAfter: '30d' }),
    hooks.disable.mutateAsync('not the one'),
  ];
  await flush();
  answerAll(unlocked.server, 401, BAD_PASSWORD);
  for (const refused of wrong) await assert.rejects(refused, { status: 401, code: 'BAD_PASSWORD' });
  await flush();
  assert.deepEqual(unlocked.auth.getSnapshot().status, open());
  assert.ok(unlocked.qc.getQueryData(queryKeys.counts));

  const lockOff = await started(off);
  const weak = hooksOf(lockOff.auth, lockOff.qc).enable.mutateAsync('aaaaaaaaaaaaaaaa');
  await flush();
  lockOff.server.waiting('POST', '/api/auth/enable').respond(400, { error: 'Use more different characters.', code: 'WEAK_PASSWORD' });
  await assert.rejects(weak, { code: 'WEAK_PASSWORD' });
  await flush();
  assert.deepEqual([...locked.shown(), ...unlocked.shown(), ...lockOff.shown()], [], 'the form says it; a toast would say it twice');
});

test('no password stays in the mutation cache once the form that sent it has let go of it', async () => {
  const { server, qc, auth } = await started();
  const hooks = hooksOf(auth, qc);
  const typed = (): string[] =>
    qc
      .getMutationCache()
      .getAll()
      .map((m) => JSON.stringify(m.state.variables))
      .filter((v) => v.includes('the old phrase here'));
  const change = hooks.change.mutateAsync({ currentPassword: 'the old phrase here', newPassword: 'the new phrase here' });
  await flush();
  server.waiting('POST', '/api/auth/change').respond(401, BAD_PASSWORD);
  await assert.rejects(change);
  assert.equal(typed().length, 1, 'while the form shows its refusal, the mutation is there');
  hooks.change.reset(); // what the form going away does: its observer lets go of the mutation
  await flush();
  assert.deepEqual(typed(), [], 'dropped at once, not five minutes later');
});
