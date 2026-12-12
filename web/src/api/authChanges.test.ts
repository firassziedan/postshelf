import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryObserver } from '@tanstack/react-query';
import type { Auth } from './auth.ts';
import { BAD_PASSWORD, LOCKED, memoryStorage, off, open, resetAuthHarness, shut, started, thenStatus } from './authHarness.ts';
import { api } from './client.ts';
import { instagramKeys } from './instagram.ts';
import { queryKeys } from './keys.ts';
import { fakeServer, flush } from './testHarness.ts';

// A change does not lock its own page (A14c). Enable, a new password and a new lock-after commit on the server before
// their new cookie reaches the browser: meanwhile the page's own requests are refused as LOCKED, and a status read can
// say locked. While one of the three is on its way in this tab, neither locks it; the status read after the change
// decides. Login, logout and disable hold nothing.

afterEach(resetAuthHarness);

type Server = ReturnType<typeof fakeServer>;
type Signal = (server: Server, auth: Auth) => Promise<void>;

/** Whether the page shows itself `unlocked` (or not) at any point from now on. */
function ever(auth: Auth, unlocked: boolean): () => boolean {
  let seen = false;
  auth.subscribe(() => {
    if (auth.getSnapshot().status?.unlocked === unlocked) seen = true;
  });
  return () => seen;
}
const everLocked = (auth: Auth) => ever(auth, false);
const everOpened = (auth: Auth) => ever(auth, true);

/** One of the page's own requests, sent now and refused as LOCKED: the session it carried has gone. */
async function refusedAsLocked(server: Server, path = '/api/instagram/requests') {
  const request = api.get(path);
  await flush();
  server.waiting('GET', path).respond(401, LOCKED);
  await assert.rejects(request, { code: 'LOCKED' });
  await flush();
}

/** A status read made now (the event stream's re-check, or the page shown again), answered locked. */
async function readsLocked(server: Server, auth: Auth) {
  const recheck = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await recheck, 'stale', 'held: the read after the change decides');
}

const TOO_MANY = { error: 'Too many wrong tries. Try again later.', code: 'TOO_MANY_ATTEMPTS', retryAt: 1_800_000_000_000 };
const WEAK = { error: 'Use more different characters.', code: 'WEAK_PASSWORD' };

/** The three changes that hold a lock: how Settings sends each, its request, and how the server can refuse it. */
const CHANGES: { name: string; run: (auth: Auth) => Promise<void>; method: string; path: string; refusals: [string, number, object][] }[] = [
  {
    name: 'turning the lock on',
    run: (auth) => auth.enable('my own long passphrase'),
    method: 'POST',
    path: '/api/auth/enable',
    refusals: [['LOCKED', 401, LOCKED], ['a weak password', 400, WEAK], ['the server out of reach', 502, {}]],
  },
  {
    name: 'a new password',
    run: (auth) => auth.changePassword('the old phrase here', 'the new phrase here'),
    method: 'POST',
    path: '/api/auth/change',
    refusals: [['LOCKED', 401, LOCKED], ['a wrong password', 401, BAD_PASSWORD], ['too many tries', 429, TOO_MANY], ['the server out of reach', 502, {}]],
  },
  {
    name: 'a new lock-after',
    run: (auth) => auth.setLockAfter('the old phrase here', '30d'),
    method: 'PUT',
    path: '/api/auth/lock-after',
    refusals: [['LOCKED', 401, LOCKED], ['a wrong password', 401, BAD_PASSWORD], ['too many tries', 429, TOO_MANY], ['the server out of reach', 502, {}]],
  },
];

test('a LOCKED answer while this tab turns the lock on does not lock it; the read after the enable opens it, with nothing forgotten', async () => {
  const { server, qc, auth, forgets, clock } = await started(off);
  const locked = everLocked(auth);
  const enable = auth.enable('my own long passphrase');
  await flush();
  // The lock is on at the server, and the browser holds back the answer and its cookie while it clears its cache.
  await refusedAsLocked(server);
  await refusedAsLocked(server, '/api/counts');
  assert.deepEqual([locked(), forgets()], [false, 0], 'nothing locks, and nothing is forgotten');
  assert.deepEqual(auth.getSnapshot().status, off, 'the page shows what it showed');

  // One more of the requests sent before the cookie came is answered while the read after the enable is on its way:
  // that read cannot tell it from a session ended since, so one more read is made, and it says open too.
  const late = api.get('/api/folders');
  await flush();
  server.waiting('POST', '/api/auth/enable').respond(204);
  await flush();
  server.waiting('GET', '/api/folders').respond(401, LOCKED);
  await assert.rejects(late, { code: 'LOCKED' });
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, open({ lockAfter: '30m', fileVault: 'off' }));
  await thenStatus(server, enable, open({ lockAfter: '30m', fileVault: 'off' }));

  assert.deepEqual(auth.getSnapshot().status, open({ lockAfter: '30m', fileVault: 'off' }));
  assert.equal(locked(), false, 'the page never locked');
  assert.equal(forgets(), 0, 'no purge');
  assert.ok(qc.getQueryData(queryKeys.counts), 'the query client still holds the library');
  assert.deepEqual(clock.waits(), [], 'settled: the wait after which a held lock locks the page is called off');
});

test('a status that reads locked while this tab changes its password does not lock it; the read after the change opens it', async () => {
  const { server, qc, auth, forgets } = await started();
  const locked = everLocked(auth);
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  await readsLocked(server, auth);
  // Another re-check, sent before the change answered and answered after its read: only the latest read counts.
  const older = auth.refresh();
  await flush();
  server.waiting('POST', '/api/auth/change').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status', 1).respond(200, open());
  await change;
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  assert.equal(await older, 'stale');

  assert.deepEqual(auth.getSnapshot().status, open());
  assert.equal(locked(), false, 'the page never locked');
  assert.equal(forgets(), 0, 'no purge');
  assert.ok(qc.getQueryData(queryKeys.counts));
});

test('a LOCKED answer, or a status that reads locked, while this tab changes its lock-after does not lock it', async () => {
  const firsts: [string, Signal, Signal][] = [
    ['a LOCKED answer first', (server) => refusedAsLocked(server), readsLocked],
    ['a status read first', readsLocked, (server) => refusedAsLocked(server)],
  ];
  for (const [order, first, then] of firsts) {
    const { server, qc, auth, forgets } = await started();
    const locked = everLocked(auth);
    const lockAfter = auth.setLockAfter('the old phrase here', '30d');
    await flush();
    await first(server, auth);
    await then(server, auth);
    server.waiting('PUT', '/api/auth/lock-after').respond(204);
    await thenStatus(server, lockAfter, open({ lockAfter: '30d' }));
    assert.deepEqual(auth.getSnapshot().status, open({ lockAfter: '30d' }), order);
    assert.deepEqual([locked(), forgets()], [false, 0], `${order}: the page never locked, and forgot nothing`);
    assert.ok(qc.getQueryData(queryKeys.counts), order);
  }
});

/** The locks a change can hold while it is on its way, besides its own LOCKED (OWN). */
const HELD: [string, Signal][] = [
  ['a LOCKED answer held', (server) => refusedAsLocked(server)],
  ['a locked status read held', readsLocked],
];
const OWN: [string, Signal][] = [['its own LOCKED held', async () => {}]];

test('a change that fails is decided at once by the read after it: one that says locked locks the page', async () => {
  for (const { name, run, method, path, refusals } of CHANGES)
    for (const [why, status, body] of refusals)
      for (const [heldAs, signal] of why === 'LOCKED' ? OWN : HELD) {
        const what = `${name}, refused with ${why}, ${heldAs}`;
        const { server, auth, forgotten } = await started(name === 'turning the lock on' ? off : open());
        const refused = run(auth);
        await flush();
        await signal(server, auth); // held while the change was on its way
        server.waiting(method, path).respond(status, body);
        await flush();
        assert.deepEqual(server.pending(), ['GET /api/auth/status'], `${what}: the read is made at once`);
        server.waiting('GET', '/api/auth/status').respond(200, shut);
        await assert.rejects(refused, what);
        assert.deepEqual(auth.getSnapshot().status, shut, `${what}: locked`);
        assert.ok(forgotten(), `${what}: and forgotten`);
      }

  // The change refused as LOCKED, and the read after it fails too: the lock is not held any longer.
  const { server, auth, forgotten } = await started();
  const refused = auth.setLockAfter('the old phrase here', '30d');
  await flush();
  server.waiting('PUT', '/api/auth/lock-after').respond(401, LOCKED);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(502, {});
  await assert.rejects(refused, { code: 'LOCKED' });
  assert.equal(auth.getSnapshot().status?.unlocked, false, 'a read that cannot settle it locks the page');
  assert.ok(forgotten());
});

test('a change that goes through, but whose own read says locked, locks the page, a lock held meanwhile or not', async () => {
  const meanwhile: Signal[] = [async () => {}, (server) => refusedAsLocked(server), readsLocked];
  for (const [index, { name, run, method, path }] of CHANGES.entries()) {
    const { server, auth, forgotten } = await started(name === 'turning the lock on' ? off : open());
    const change = run(auth);
    await flush();
    await meanwhile[index](server, auth);
    server.waiting(method, path).respond(204);
    await thenStatus(server, change, shut);
    assert.deepEqual(auth.getSnapshot().status, shut, name);
    assert.ok(forgotten(), name);
  }
});

test('a LOCKED that comes while the read after a change is on its way is checked by one more read, which locks a session ended meanwhile', async () => {
  const { server, auth, forgotten } = await started();
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  server.waiting('POST', '/api/auth/change').respond(204);
  await flush();
  // Sent with the new cookie, after the change: another browser has just ended every session.
  await refusedAsLocked(server);
  server.waiting('GET', '/api/auth/status').respond(200, open()); // read by the server before that
  await flush();
  assert.deepEqual(server.pending(), ['GET /api/auth/status'], 'the LOCKED is not taken as settled: one more read');
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await change;
  assert.deepEqual(auth.getSnapshot().status, shut);
  assert.ok(forgotten());

  // And when that read cannot be made, the page locks.
  const again = await started();
  const lockAfter = again.auth.setLockAfter('the old phrase here', '30d');
  await flush();
  again.server.waiting('PUT', '/api/auth/lock-after').respond(204);
  await flush();
  await refusedAsLocked(again.server);
  again.server.waiting('GET', '/api/auth/status').respond(200, open({ lockAfter: '30d' }));
  await flush();
  again.server.waiting('GET', '/api/auth/status').respond(502, {});
  await lockAfter;
  assert.equal(again.auth.getSnapshot().status?.unlocked, false);
  assert.ok(again.forgotten());

  // The same when a locked status read was held during the change, and the read after it fails.
  const third = await started();
  const change2 = third.auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  await readsLocked(third.server, third.auth);
  third.server.waiting('POST', '/api/auth/change').respond(204);
  await flush();
  third.server.waiting('GET', '/api/auth/status').respond(502, {});
  await change2;
  assert.equal(third.auth.getSnapshot().status?.unlocked, false, 'a held locked read that nothing settled locks the page');
  assert.ok(third.forgotten());
});

test('the read after a change, overtaken by a newer status read, still settles what was held: the page never locks', async () => {
  const { server, auth, forgets } = await started(off);
  const locked = everLocked(auth);
  const enable = auth.enable('my own long passphrase');
  await flush();
  await refusedAsLocked(server);
  server.waiting('POST', '/api/auth/enable').respond(204);
  await flush();
  // The event stream, refused in the window, re-checks while the enable's read is on its way.
  const recheck = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status', 0).respond(200, open({ lockAfter: '30m' }));
  await flush();
  assert.deepEqual(server.pending(), ['GET /api/auth/status'], 'it settled what was held: no read more than the re-check');
  assert.equal(locked(), false, 'and no lock');
  server.waiting('GET', '/api/auth/status').respond(200, open({ lockAfter: '30m' }));
  assert.equal(await recheck, 'read', 'the re-check counts');
  await enable;
  assert.deepEqual(auth.getSnapshot().status, open({ lockAfter: '30m' }));
  assert.deepEqual([locked(), forgets()], [false, 0]);

  // A LOCKED that comes while the change's read is on its way, and that read overtaken: one more read, as when it
  // answers, and the re-check, sent after the LOCKED, settles it too.
  const again = await started();
  const lockedAgain = everLocked(again.auth);
  const change = again.auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  again.server.waiting('POST', '/api/auth/change').respond(204);
  await flush();
  await refusedAsLocked(again.server);
  const recheck2 = again.auth.refresh();
  await flush();
  again.server.waiting('GET', '/api/auth/status', 0).respond(200, open());
  await flush();
  assert.deepEqual(again.server.pending(), ['GET /api/auth/status', 'GET /api/auth/status'], 'one more read');
  again.server.waiting('GET', '/api/auth/status', 0).respond(200, open());
  assert.equal(await recheck2, 'stale');
  again.server.waiting('GET', '/api/auth/status').respond(200, open());
  await change;
  assert.deepEqual(again.auth.getSnapshot().status, open());
  assert.deepEqual([lockedAgain(), again.forgets()], [false, 0]);
});

test('the hold ends with the change: a LOCKED after it, gone through or refused, locks the page at once', async () => {
  for (const { name, run, method, path, refusals } of CHANGES) {
    const before = name === 'turning the lock on' ? off : open();
    const done = await started(before);
    const change = run(done.auth);
    await flush();
    done.server.waiting(method, path).respond(204);
    await thenStatus(done.server, change, open());
    await refusedAsLocked(done.server);
    assert.equal(done.auth.getSnapshot().status?.unlocked, false, `${name}, gone through: locked`);
    assert.ok(done.forgotten(), `${name}, gone through: and forgotten`);

    // Refused with nothing held: no read, and nothing held after it either.
    const [why, status, body] = refusals[1];
    const failed = await started(before);
    const refused = run(failed.auth);
    await flush();
    failed.server.waiting(method, path).respond(status, body);
    await assert.rejects(refused);
    assert.deepEqual(failed.server.pending(), [], `${name}, refused with ${why}: nothing to read`);
    await refusedAsLocked(failed.server);
    assert.equal(failed.auth.getSnapshot().status?.unlocked, false, `${name}, refused with ${why}: locked`);
    assert.ok(failed.forgotten(), `${name}, refused with ${why}: and forgotten`);
  }
});

test('a lock is held for 10 s at most: a change that is never answered does not keep the library open', async () => {
  const { server, auth, clock, forgotten } = await started();
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  await refusedAsLocked(server);
  await refusedAsLocked(server);
  assert.equal(auth.getSnapshot().status?.unlocked, true, 'held');
  assert.deepEqual(clock.waits(), [10_000], 'one wait, from the first lock held');
  clock.pass();
  assert.equal(auth.getSnapshot().status?.unlocked, false, 'the wait is over: locked');
  assert.ok(forgotten());

  // The change, answered at last, gave this browser a session: its own read decides, as ever.
  server.waiting('POST', '/api/auth/change').respond(204);
  await thenStatus(server, change, open());
  assert.equal(auth.getSnapshot().status?.unlocked, true);
});

test('a Lock now while this tab changes its password ends the session the change brings too: the page never opens', async () => {
  const browser = memoryStorage();
  const { server, auth, clock } = await started(open(), { browser });
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  const lockNow = auth.lockNow();
  const opened = everOpened(auth);
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204); // ends the session the change was sent with
  await lockNow;
  // The change commits after that, and its answer gives this browser a new session, which no logout has ended.
  server.waiting('POST', '/api/auth/change').respond(204);
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/logout'], 'a logout with the new session, before any status read');
  assert.ok(browser.items.has('igd.logoutOwed'), 'owed again');
  server.waiting('POST', '/api/auth/logout').respond(502, {});
  await change;
  assert.deepEqual(server.pending(), [], 'nothing read while it fails');
  assert.ok(browser.items.has('igd.logoutOwed'), 'still owed');
  assert.equal(auth.getSnapshot().logoutOwed, true);

  clock.pass();
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await flush();
  assert.deepEqual(auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });
  assert.equal(browser.items.size, 0);
  assert.equal(opened(), false, 'the page never opened');
});

test('a Lock now in another tab while this one changes its lock-after: the new session is logged out, and no tab opens', async () => {
  const browser = memoryStorage();
  const pressed = await started(open(), { browser });
  const changed = await started(open(), { browser, server: pressed.server });
  const { server } = pressed;
  const lockAfter = changed.auth.setLockAfter('the old phrase here', '30d');
  await flush();
  const lockNow = pressed.auth.lockNow();
  const opened = [everOpened(pressed.auth), everOpened(changed.auth)];
  assert.equal(changed.auth.getSnapshot().status?.unlocked, false, 'the changing tab locks with it');
  await flush();
  server.waiting('POST', '/api/auth/logout').respond(204);
  await lockNow;
  assert.equal(browser.items.has('igd.logoutOwed'), false);
  server.waiting('PUT', '/api/auth/lock-after').respond(204);
  await flush();
  assert.deepEqual(server.pending(), ['POST /api/auth/logout'], 'a logout with the new session, before any status read');
  assert.ok(browser.items.has('igd.logoutOwed'), 'owed by every tab until it gets through');
  server.waiting('POST', '/api/auth/logout').respond(204);
  await thenStatus(server, lockAfter, shut);
  assert.equal(browser.items.has('igd.logoutOwed'), false);
  for (const tab of [pressed, changed]) assert.equal(tab.auth.getSnapshot().status?.unlocked, false);
  assert.deepEqual(
    opened.map((ever) => ever()),
    [false, false],
    'neither tab ever opened',
  );
});

test('a Lock now over before a change started, here or in another tab, owes nothing after it: no logout ends the new session', async () => {
  type Browser = ReturnType<typeof memoryStorage>;
  const lockNows: [string, (server: Server, auth: Auth, browser: Browser) => Promise<void>][] = [
    [
      'here',
      async (server, auth) => {
        const lockNow = auth.lockNow();
        await flush();
        server.waiting('POST', '/api/auth/logout').respond(204);
        await lockNow;
      },
    ],
    [
      'in another tab',
      async (_server, _auth, browser) => {
        const other = browser.tab().storage();
        other.setItem('igd.logoutOwed', String(Date.now()));
        other.removeItem('igd.logoutOwed'); // its logout got through
      },
    ],
  ];
  for (const [where, lockNow] of lockNows) {
    const browser = memoryStorage();
    const { server, auth } = await started(open(), { browser });
    await lockNow(server, auth, browser);
    const login = auth.login('the old phrase here');
    await flush();
    server.waiting('POST', '/api/auth/login').respond(204);
    await thenStatus(server, login, open());
    const change = auth.changePassword('the old phrase here', 'the new phrase here');
    await flush();
    server.waiting('POST', '/api/auth/change').respond(204);
    await flush();
    assert.deepEqual(server.pending(), ['GET /api/auth/status'], `${where}: the read after the change, and no logout`);
    await thenStatus(server, change, open());
    assert.equal(browser.items.size, 0, `${where}: nothing owed`);
    assert.deepEqual(auth.getSnapshot(), { status: open(), veiled: false, error: null, logoutOwed: false }, where);
  }
});

test('a query refused as LOCKED while a change held the lock is fetched again once the read after the change opens the page', async () => {
  const { server, qc, auth } = await started(off);
  const enable = auth.enable('my own long passphrase');
  await flush();
  const requests = new QueryObserver(qc, {
    queryKey: instagramKeys.requests,
    queryFn: ({ signal }) => api.get<unknown[]>('/api/instagram/requests', signal),
  });
  const stop = requests.subscribe(() => {});
  await flush();
  server.waiting('GET', '/api/instagram/requests').respond(401, LOCKED);
  await flush();
  assert.equal(requests.getCurrentResult().error?.message, LOCKED.error, 'held: the list says it is locked');
  server.waiting('POST', '/api/auth/enable').respond(204);
  await thenStatus(server, enable, open({ lockAfter: '30m' }));
  await flush();
  assert.deepEqual(server.pending(), ['GET /api/instagram/requests'], 'fetched again');
  server.waiting('GET', '/api/instagram/requests').respond(200, []);
  await flush();
  assert.deepEqual([requests.getCurrentResult().data, requests.getCurrentResult().error], [[], null]);
  stop();
});

test('a LOCKED answer while a login or turning the lock off is on its way locks the page at once, as before', async () => {
  const { server, auth, forgotten } = await started();
  const disable = auth.disable('the old phrase here');
  await flush();
  await refusedAsLocked(server);
  assert.equal(auth.getSnapshot().status?.unlocked, false, 'turning it off: locked before it is answered');
  assert.ok(forgotten());
  server.waiting('POST', '/api/auth/disable').respond(401, LOCKED);
  await assert.rejects(disable, { code: 'LOCKED' });

  const shutOut = await started(shut);
  const before = shutOut.forgets();
  const login = shutOut.auth.login('my own long passphrase');
  await flush();
  await refusedAsLocked(shutOut.server);
  assert.equal(shutOut.forgets(), before + 1, 'a login: the LOCKED forgets what came since, before the login is answered');
  shutOut.server.waiting('POST', '/api/auth/login').respond(204);
  await thenStatus(shutOut.server, login, open());
  assert.equal(shutOut.auth.getSnapshot().status?.unlocked, true);
});

test('a lock already in place when a change starts stays in place, and each LOCKED still forgets', async () => {
  const { server, auth, forgets } = await started();
  auth.lock();
  const opened = everOpened(auth);
  const change = auth.changePassword('the old phrase here', 'the new phrase here');
  await flush();
  await refusedAsLocked(server);
  assert.equal(forgets(), 2, 'forgotten again, as before');
  server.waiting('POST', '/api/auth/change').respond(401, LOCKED);
  await assert.rejects(change, { code: 'LOCKED' });
  await flush();
  assert.deepEqual(auth.getSnapshot().status, shut);
  assert.equal(opened(), false, 'never opened meanwhile');
});
