import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MutationObserver } from '@tanstack/react-query';
import type { AuthStatus } from '../../../shared/auth.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import { createAuth } from './auth.ts';
import type { Auth } from './auth.ts';
import { LOCKED, fakeClock, open, resetAuthHarness, shut, started, thenStatus } from './authHarness.ts';
import { eachOpen, whenOpen } from './authOpen.ts';
import { api } from './client.ts';
import { queryKeys } from './keys.ts';
import { fakeServer, flush } from './testHarness.ts';
import { uploadImportFiles } from './uploadImport.ts';

// The password lock on the client (A14): the status, and the purge on the first LOCKED. The client is built the way
// the app builds it, and the server is the harness's fake `fetch`, answered by each test. The lock's own requests
// (log in, Lock now, the Settings forms) are in authRequests.test.ts.

afterEach(resetAuthHarness);

test('before the first answer there is no status; the answer is the status', async () => {
  const server = fakeServer();
  const qc = createQueryClient(createToasts());
  const auth = createAuth(qc);
  assert.deepEqual(auth.getSnapshot(), { status: null, veiled: false, error: null, logoutOwed: false });
  const seen: (AuthStatus | null)[] = [];
  auth.subscribe(() => seen.push(auth.getSnapshot().status));
  const first = auth.refresh();
  await flush();
  assert.deepEqual(server.log(), ['GET /api/auth/status']);
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await first;
  assert.deepEqual(seen, [shut]);
  auth.dispose();
});

test('the first LOCKED answer forgets everything: the cache is emptied, the status reads locked, and no toast appears', async () => {
  const { server, qc, auth, toasts, forgotten, forgets, shown } = await started();
  toasts.info("2 notes couldn't be saved: @baker and @cook. Open the posts to retry.");
  const read = qc.fetchQuery({ queryKey: queryKeys.labels, queryFn: ({ signal }) => api.get('/api/labels', signal) });
  const write = new MutationObserver(qc, { mutationFn: () => api.post('/api/folders', { name: 'Trips' }) }).mutate();
  // Given up by the purge too, as every request on its way is (authPurge.test.ts): refused as LOCKED would refuse it.
  const writeRefused = assert.rejects(write, { status: 401, code: 'LOCKED' });
  await flush();
  server.waiting('GET', '/api/labels').respond(401, LOCKED);
  await assert.rejects(read); // given up by the purge, as every read on its way is (the next test)
  await flush();
  assert.ok(forgotten(), 'nothing from the library is left in the cache');
  assert.equal(forgets(), 1, 'nor in the stores beside it');
  assert.deepEqual(shown(), [], 'a toast that was up, naming accounts, is gone with the rest');
  // Locked, and the FileVault state (only for an unlocked browser) is gone with the rest.
  assert.deepEqual(auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false });

  await writeRefused;
  await flush();
  assert.deepEqual(shown(), [], 'no toast, for the read or the write');
  assert.deepEqual(server.pending(), [], 'nothing was retried, and no status read was needed');
});

test('the purge also gives up the reads still on their way, so their answers never reach the page', async () => {
  const { server, qc, forgotten } = await started();
  const slow = qc.fetchQuery({ queryKey: queryKeys.folders, queryFn: ({ signal }) => api.get('/api/folders', signal) });
  const refused = qc.fetchQuery({ queryKey: queryKeys.imports, queryFn: ({ signal }) => api.get('/api/imports', signal) });
  await flush();
  server.waiting('GET', '/api/imports').respond(401, LOCKED);
  await Promise.all([assert.rejects(refused), assert.rejects(slow)]);
  assert.deepEqual(server.pending(), [], 'the read of the folders was cancelled: its request was aborted');
  assert.ok(forgotten());
});

test('a LOCKED answer to a plain request, outside React Query, forgets everything too', async () => {
  const { server, auth, forgotten, forgets } = await started();
  const save = api.patch('/api/posts/1', { note: 'ملاحظة' });
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(401, LOCKED);
  await assert.rejects(save, { code: 'LOCKED' });
  await flush();
  assert.ok(forgotten());
  assert.equal(forgets(), 1);
  assert.equal(auth.getSnapshot().status?.unlocked, false);
});

test('a LOCKED answer to the upload forgets everything too: its XMLHttpRequest makes its error as every request does', async () => {
  const { auth, forgotten } = await started();
  const realXhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = class {
    upload = {};
    responseType = '';
    status = 401;
    statusText = 'Unauthorized';
    responseText = JSON.stringify(LOCKED);
    onload: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    send() {
      queueMicrotask(() => this.onload?.());
    }
  } as unknown as typeof XMLHttpRequest;
  try {
    await assert.rejects(uploadImportFiles([new File(['[]'], 'saved_posts.json')]), { status: 401, code: 'LOCKED' });
  } finally {
    globalThis.XMLHttpRequest = realXhr;
  }
  await flush();
  assert.ok(forgotten());
  assert.equal(auth.getSnapshot().status?.unlocked, false);
});

test('a status that reads locked forgets everything; one that reads open keeps what the page holds', async () => {
  const { server, qc, auth, forgotten, forgets } = await started();
  await thenStatus(server, auth.refresh(), open());
  assert.ok(qc.getQueryData(queryKeys.counts), 'still open: nothing forgotten');
  assert.equal(forgets(), 0);
  await thenStatus(server, auth.refresh(), shut);
  assert.ok(forgotten());
  assert.equal(forgets(), 1);
  assert.deepEqual(auth.getSnapshot().status, shut);
});

test('an older status answer never undoes a lock or a newer answer', async () => {
  const { server, auth } = await started();
  const before = auth.refresh();
  await flush();
  const raw = api.get('/api/counts');
  await flush();
  server.waiting('GET', '/api/counts').respond(401, LOCKED);
  await assert.rejects(raw);
  await flush();
  // Read before the lock, answered after it.
  server.waiting('GET', '/api/auth/status').respond(200, open());
  await before;
  assert.equal(auth.getSnapshot().status?.unlocked, false, 'the lock stands');

  const first = auth.refresh();
  const second = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status', 1).respond(200, open());
  await second;
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  await first;
  assert.equal(auth.getSnapshot().status?.unlocked, true, 'the later read decides, whichever answers last');
});

test("a late LOCKED, of a request sent before the page locked, does not undo a login's status read", async () => {
  const { server, auth, forgets } = await started(shut);
  const before = forgets(); // the first status read, which said locked
  const late = api.post('/api/folders', { name: 'Trips' });
  const login = auth.login('my own long passphrase');
  await flush();
  server.waiting('POST', '/api/auth/login').respond(204);
  await flush(); // the login's status read is on its way
  server.waiting('POST', '/api/folders').respond(401, LOCKED);
  await assert.rejects(late, { code: 'LOCKED' });
  await flush();
  assert.equal(forgets(), before + 1, 'the late LOCKED still forgets what it can');
  await thenStatus(server, login, open());
  assert.equal(auth.getSnapshot().status?.unlocked, true, 'and the page opens on the answer to the read it made');
});

test('a page out of sight while the lock is on is veiled until the status has been read again', async () => {
  const { server, auth } = await started();
  const before = auth.refresh(); // read while the page was still in sight
  await flush();
  auth.veil();
  assert.equal(auth.getSnapshot().veiled, true);
  server.waiting('GET', '/api/auth/status').respond(200, open());
  await before;
  assert.equal(auth.getSnapshot().veiled, true, 'an answer to a read made before the page was hidden lifts nothing');
  await thenStatus(server, auth.refresh(), open());
  assert.equal(auth.getSnapshot().veiled, false);

  auth.veil();
  await thenStatus(server, auth.refresh(), shut);
  assert.deepEqual(auth.getSnapshot(), { status: shut, veiled: false, error: null, logoutOwed: false }, 'locked meanwhile: the lock screen, not the veil');

  const lockOff = await started({ enabled: false, unlocked: true, lockAfter: '30m' });
  lockOff.auth.veil();
  assert.equal(lockOff.auth.getSnapshot().veiled, false, 'with the lock off there is nothing to wait for');
});

test('an open answer that comes while the page is still out of sight keeps the veil, until a read as it shows again', async () => {
  let hidden = false;
  const { server, auth } = await started(open(), { hidden: () => hidden });
  hidden = true;
  auth.veil();
  // A refused event stream in the background tab asks for the status, and the server says open.
  await thenStatus(server, auth.refresh(), open());
  assert.equal(auth.getSnapshot().veiled, true, 'nobody has looked yet: the library stays veiled');
  hidden = false;
  await thenStatus(server, auth.refresh(), open());
  assert.equal(auth.getSnapshot().veiled, false, 'the read made as the page shows lifts it');
});

test('a status read that fails is kept as an error, and the status stays as it was', async () => {
  const server = fakeServer();
  const qc = createQueryClient(createToasts());
  const auth = createAuth(qc);
  const first = auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(502, {});
  await first;
  assert.deepEqual(auth.getSnapshot(), {
    status: null,
    veiled: false,
    error: 'Cannot reach the dashboard server. Is it running?',
    logoutOwed: false,
  });
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual(auth.getSnapshot(), { status: open(), veiled: false, error: null, logoutOwed: false });
  auth.dispose();
});

test('whenOpen waits for the first open status, and runs once', async () => {
  const { server, auth } = await started(shut);
  let runs = 0;
  whenOpen(auth, () => (runs += 1));
  await thenStatus(server, auth.refresh(), shut);
  assert.equal(runs, 0, 'nothing while locked');
  await thenStatus(server, auth.refresh(), open());
  await thenStatus(server, auth.refresh(), open());
  assert.equal(runs, 1);
});

test('eachOpen runs once the dashboard has been open a while, and again each time it opens after a lock, never while it stays open', async () => {
  const { server, auth } = await started(shut);
  const clock = fakeClock();
  let runs = 0;
  eachOpen(auth, () => (runs += 1), 1_000, clock.later);
  await thenStatus(server, auth.refresh(), shut);
  assert.deepEqual([runs, clock.waits()], [0, []], 'nothing while locked');
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual([runs, clock.waits()], [0, [1_000]], 'not at once: the app has only just mounted');
  clock.pass();
  assert.equal(runs, 1);
  await thenStatus(server, auth.refresh(), open({ lockAfter: '30d' }));
  auth.veil();
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual([runs, clock.waits()], [1, []], 'once as it opens: not at each change while open, nor as a veil lifts');
  auth.lock();
  await thenStatus(server, auth.refresh(), open());
  clock.pass();
  assert.equal(runs, 2, 'and once more as it opens again after a lock');

  const already = await started(open());
  let at = 0;
  const stop = eachOpen(already.auth, () => (at += 1), 1_000, clock.later);
  assert.deepEqual(clock.waits(), [1_000], 'open already: the wait starts at once');
  stop();
  assert.deepEqual([at, clock.waits()], [0, []], 'and stopping calls it off');
});

test('eachOpen holds its run back while the app is not on screen, and runs it once it is again', async () => {
  const { server, auth } = await started(open());
  const clock = fakeClock();
  let runs = 0;
  eachOpen(auth, () => (runs += 1), 1_000, clock.later);
  auth.lock();
  assert.deepEqual([runs, clock.waits()], [0, []], 'locked before the wait was over: called off');
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual(clock.waits(), [1_000], 'still owed, as the dashboard opens again');
  auth.veil();
  assert.deepEqual([runs, clock.waits()], [0, []], 'veiled before the wait was over: called off, its toast region inert');
  await thenStatus(server, auth.refresh(), open());
  assert.deepEqual(clock.waits(), [1_000], 'the veil lifted: waited for again');
  clock.pass();
  assert.equal(runs, 1);
});

test('eachOpen keeps a single wait however often the view changes while it runs, so a lock or a veil calls off all of it', async () => {
  // Every change to the view is a check with the notice due and the app on screen. A wait started by a check that
  // finds one running would be lost track of: the lock or the veil would call off only the last, and the notice would
  // run for a locked or veiled app when the first wait ended.
  const ways: [string, (auth: Auth) => void][] = [
    ['a lock', (auth) => auth.lock()],
    ['a veil', (auth) => auth.veil()],
  ];
  for (const [name, away] of ways) {
    const { server, auth } = await started(open());
    const clock = fakeClock();
    let runs = 0;
    eachOpen(auth, () => (runs += 1), 1_000, clock.later);
    assert.deepEqual(clock.waits(), [1_000], `${name}: the wait starts at once`);
    await thenStatus(server, auth.refresh(), open({ lockAfter: '30d' }));
    await thenStatus(server, auth.refresh(), open({ lockAfter: '30m' }));
    assert.deepEqual(clock.waits(), [1_000], `${name}: two changes that keep it open, and still one wait`);
    away(auth);
    assert.deepEqual(clock.waits(), [], `${name}: before the wait was over, all of it is called off`);
    clock.pass();
    assert.equal(runs, 0, `${name}: the notice does not run`);
  }
});
