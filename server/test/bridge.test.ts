import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BridgeResponse } from '../../shared/instagram.ts';
import { DEFAULT_JOB_TIMEOUT_MS, LOGGED_OUT, OTHER_ACCOUNT } from '../src/bridge/hub.ts';
import { getBoundAccount, getPairingCode } from '../src/bridge/pairing.ts';
import { BRIDGE_PROTOCOL, isAllowedJobPath, JOB_PATH_PATTERN, parseExtensionMessage } from '../src/bridge/protocol.ts';
import { BridgeUnavailableError, IgHardStopError } from '../src/instagram/errors.ts';
import { mediaInfoPath, savedFeedPath } from '../src/instagram/feed.ts';
import type { IgJob } from '../src/instagram/pacer.ts';
import { serveTestApp, until } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';
import { connectFakeExtension, FAKE_EXTENSION_VERSION, FAKE_USER_AGENT, FakeJobError } from './support/fakeExtension.ts';
import type { FakeExtensionOptions } from './support/fakeExtension.ts';

const PAGE: BridgeResponse = {
  status: 200,
  finalUrl: 'https://www.instagram.com/api/v1/feed/saved/posts/?count=50',
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: '{"items":[],"more_available":false,"status":"ok"}',
};
/** What another account's library would answer: it must never reach the caller. */
const OTHER_LIBRARY: BridgeResponse = { ...PAGE, body: '{"items":[{"media":{"code":"SECRET"}}],"status":"ok"}' };
const FEED: IgJob = { lane: 'background', kind: 'saved_feed', path: savedFeedPath(null) };
const REAL_IO = { timeout: 10_000 };

type Ctx = Awaited<ReturnType<typeof setup>>;

/** The app on a free port over a fake clock, with its pairing code. */
async function setup(t: TestContext) {
  const clock = createFakeClock();
  const ctx = await serveTestApp(t, { clock });
  return { ...ctx, clock, code: getPairingCode(ctx.db) };
}

function connect(ctx: Ctx, over: Partial<FakeExtensionOptions> = {}) {
  return connectFakeExtension({ port: ctx.port, token: ctx.code, respond: () => PAGE, ...over });
}

/** A promise and the function that resolves it. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const unavailable = (reason: string) => (err: unknown) => err instanceof BridgeUnavailableError && err.reason === reason;

test('the job allow-list takes only saved-feed pages and post info', () => {
  for (const path of [
    savedFeedPath(null),
    savedFeedPath('QVFE+abc/='),
    '/api/v1/feed/saved/posts/?count=50&max_id=QVFE%2Babc',
    '/api/v1/feed/saved/posts/',
    mediaInfoPath('3544444444444444444'),
  ])
    assert.equal(isAllowedJobPath(path), true, path);
  for (const path of [
    '/api/v1/web/save/1/',
    '/api/v1/web/likes/1/like/',
    '/accounts/edit/',
    'https://evil.com/api/v1/feed/saved/posts/',
    '//evil.com/api/v1/feed/saved/posts/',
    '/api/v1/feed/saved/posts/../../x',
    '/api/v1/feed/saved/posts/#x',
    '/api/v1/feed/saved/posts/?a=<script>',
    '/api/v1/feed/saved/posts/?count=50 ',
    '/api/v1/media/abc/info/',
    `/api/v1/media/${'1'.repeat(26)}/info/`,
    '/api/v1/media/1/info',
    '/API/v1/media/1/info/',
    `/api/v1/feed/saved/posts/?${'a'.repeat(5000)}`,
    '',
  ])
    assert.equal(isAllowedJobPath(path), false, path);
  assert.equal(isAllowedJobPath(42 as unknown as string), false);
  assert.equal(BRIDGE_PROTOCOL, 'ig-bridge.v1');
  assert.equal(JOB_PATH_PATTERN.source, String.raw`^\/api\/v1\/(?:feed\/saved\/posts\/|media\/\d{1,25}\/info\/)(?:\?[A-Za-z0-9_.%=&+-]*)?$`);
});

test('extension messages are read strictly: unknown types, extra or missing fields and odd values are refused', () => {
  const hello = { type: 'hello', version: '0.2.0', igUserId: null, userAgent: 'Chrome', tabReady: false };
  const result = { type: 'result', id: 'job-1', response: PAGE, igUserId: '111' };
  const failure = { type: 'result', id: 'job-1', error: 'no_tab', message: 'No Instagram tab' };
  const status = { type: 'status', igUserId: '111', tabReady: true };
  for (const message of [hello, result, failure, status, { type: 'ping' }, { type: 'pong' }])
    assert.deepEqual(parseExtensionMessage(JSON.stringify(message)), message);

  const refused: unknown[] = [
    { type: 'welcome' },
    { type: 'job', id: 'x', path: '/api/v1/media/1/info/' },
    { ...hello, extra: 1 },
    { type: 'hello', version: '0.2.0', igUserId: null, userAgent: 'Chrome' },
    { ...hello, tabReady: 'yes' },
    { ...hello, igUserId: 111 },
    { ...hello, igUserId: '' },
    { ...hello, version: '' },
    { ...result, id: 'x'.repeat(65) },
    { ...result, id: '' },
    { ...result, response: { ...PAGE, status: 1000 } },
    { ...result, response: { ...PAGE, status: -1 } },
    { ...result, response: { ...PAGE, status: 200.5 } },
    { ...result, response: { ...PAGE, status: '200' } },
    { ...result, response: { ...PAGE, body: null } },
    { ...result, response: { ...PAGE, redirected: 0 } },
    { ...result, response: { ...PAGE, headers: {} } },
    { ...result, response: { status: 200, finalUrl: '', redirected: false, contentType: '' } },
    { ...result, response: [PAGE] },
    { ...result, error: 'failed', message: 'both' },
    { ...failure, error: 'crashed' },
    { type: 'result', id: 'job-1', error: 'failed' },
    { ...status, tabReady: null },
    { type: 'ping', id: 1 },
    { type: 'PING' },
    ['ping'],
    null,
    'ping',
  ];
  for (const message of refused) assert.equal(parseExtensionMessage(JSON.stringify(message)), null, JSON.stringify(message));
  for (const text of ['', '{', 'not json', '{"type":"ping"} x', '{"__proto__":{"x":1},"type":"ping"}'])
    assert.equal(parseExtensionMessage(text), null, text);
  assert.equal(parseExtensionMessage(JSON.stringify({ ...result, id: 'x'.repeat(64) }))?.type, 'result');
});

test('pairing round trip: the right code from an extension connects, and jobs come back with its answer', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const { hub } = ctx.instagram;
  assert.deepEqual(hub.state(), {
    paired: false,
    connected: false,
    tabReady: false,
    extensionVersion: null,
    igUserId: null,
    boundAccount: null,
    userAgent: null,
  });
  const fake = await connect(ctx);
  assert.deepEqual(hub.state(), {
    paired: true,
    connected: true,
    tabReady: true,
    extensionVersion: FAKE_EXTENSION_VERSION,
    igUserId: '111',
    boundAccount: null,
    userAgent: FAKE_USER_AGENT,
  });
  assert.deepEqual(await hub.transport(savedFeedPath(null)), PAGE);
  assert.deepEqual(fake.jobs, [savedFeedPath(null)]);
  assert.equal(hub.state().boundAccount, '111');
  assert.deepEqual(ctx.instagram.status().bridge, hub.state());
});

test('the first result binds the account; another account stops every lane and its data is dropped', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const { hub, pacer } = ctx.instagram;
  const first = await connect(ctx);
  assert.deepEqual(await pacer.request(FEED), { type: 'ok', data: JSON.parse(PAGE.body) });
  assert.equal(getBoundAccount(ctx.db), '111');

  // Chrome is now logged into account 222 (the extension reconnects, replacing the first socket).
  const other = await connect(ctx, { igUserId: '222', respond: () => OTHER_LIBRARY });
  assert.equal(await first.closed, 4000);
  const rejected = assert.rejects(pacer.request(FEED), (err) => err instanceof IgHardStopError && err.reason === OTHER_ACCOUNT);
  await ctx.clock.advance(12_000); // the background lane's gap after the first request
  await rejected;
  assert.deepEqual(other.jobs, [savedFeedPath(null)]);
  assert.deepEqual(pacer.status().pause, { kind: 'hard_stop', reason: OTHER_ACCOUNT, at: ctx.clock.now() });
  assert.equal(getBoundAccount(ctx.db), '111');
  assert.equal(hub.state().igUserId, '222');
  // Called directly, the transport refuses the other account's answer too.
  await assert.rejects(hub.transport(savedFeedPath(null)), (err) => err instanceof IgHardStopError && err.reason === OTHER_ACCOUNT);
  // Nothing else is sent while paused.
  await assert.rejects(pacer.request(FEED), /paused/);
  assert.equal(other.jobs.length, 2);
});

test('a result from a logged-out Chrome is a hard stop, and binds nothing', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const { hub, pacer } = ctx.instagram;
  await connect(ctx, { igUserId: null, respond: () => OTHER_LIBRARY });
  assert.equal(hub.state().connected, true); // a hello without an account is fine
  await assert.rejects(pacer.request(FEED), (err) => err instanceof IgHardStopError && err.reason === LOGGED_OUT);
  assert.equal(pacer.status().pause?.kind, 'hard_stop');
  assert.equal(pacer.status().pause?.reason, LOGGED_OUT);
  assert.equal(getBoundAccount(ctx.db), null);
  await assert.rejects(hub.transport(savedFeedPath(null)), (err) => err instanceof IgHardStopError && err.reason === LOGGED_OUT);
});

test('the transport refuses any other path without sending it', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const fake = await connect(ctx);
  for (const path of ['/api/v1/web/save/1/', '/accounts/edit/', '//evil.com/api/v1/feed/saved/posts/', '/api/v1/media/1/info/#x'])
    await assert.rejects(ctx.instagram.hub.transport(path), /only/, path);
  // Messages arrive in order, so had any of them been sent, it would be listed before this one.
  await ctx.instagram.hub.transport(mediaInfoPath('1'));
  assert.deepEqual(fake.jobs, ['/api/v1/media/1/info/']);
});

test('no extension: not sent; a socket that closes mid-job: maybe sent, rejected at once', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const { hub } = ctx.instagram;
  await assert.rejects(hub.transport(savedFeedPath(null)), unavailable('not_connected'));

  const gotJob = deferred();
  const fake = await connect(ctx, {
    respond: () => {
      gotJob.resolve();
      return new Promise<never>(() => {});
    },
  });
  const start = ctx.clock.now();
  const rejected = assert.rejects(hub.transport(savedFeedPath(null)), unavailable('timeout'));
  await gotJob.promise;
  await fake.close();
  await rejected;
  assert.ok(ctx.clock.now() - start < 1000, 'rejected without waiting for any timeout');
  assert.equal(hub.state().connected, false);
  await assert.rejects(hub.transport(savedFeedPath(null)), unavailable('not_connected'));
});

test('a job the extension never answers times out as maybe sent', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const fake = await connect(ctx, { respond: () => new Promise<never>(() => {}) });
  const rejected = assert.rejects(ctx.instagram.hub.transport(savedFeedPath(null)), unavailable('timeout'));
  await until(() => fake.jobs.length === 1);
  await ctx.clock.advance(DEFAULT_JOB_TIMEOUT_MS - 1);
  await ctx.clock.advance(1);
  await rejected;
  assert.equal(ctx.instagram.hub.state().connected, true); // the connection itself is fine
});

test('an aborted job rejects at once and its late answer is ignored', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const late = deferred<BridgeResponse>();
  let calls = 0;
  const fake = await connect(ctx, { respond: () => (++calls === 1 ? late.promise : PAGE) });
  const controller = new AbortController();
  const rejected = assert.rejects(ctx.instagram.hub.transport(savedFeedPath(null), controller.signal));
  await until(() => fake.jobs.length === 1);
  controller.abort();
  await rejected;
  late.resolve(OTHER_LIBRARY);
  assert.deepEqual(await ctx.instagram.hub.transport(mediaInfoPath('2')), PAGE);
  // An already-aborted signal is refused before anything is sent.
  await assert.rejects(ctx.instagram.hub.transport(mediaInfoPath('3'), AbortSignal.abort()));
  assert.equal(fake.jobs.length, 2);
});

test('bridge errors map to the pacer: no_tab and timeout as such, failed and unreadable results as plain errors', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const answers: (() => BridgeResponse)[] = [
    () => {
      throw new FakeJobError('no_tab');
    },
    () => {
      throw new FakeJobError('timeout');
    },
    () => {
      throw new FakeJobError('failed');
    },
    () => ({ ...PAGE, status: 1000 }),
    () => ({ ...PAGE, cookies: 'sessionid=x' }) as BridgeResponse,
  ];
  let n = 0;
  await connect(ctx, { respond: () => answers[n++]() });
  const { hub } = ctx.instagram;
  await assert.rejects(hub.transport(savedFeedPath(null)), unavailable('no_tab'));
  assert.equal(hub.state().tabReady, false);
  await assert.rejects(hub.transport(savedFeedPath(null)), unavailable('timeout'));
  for (let i = 0; i < 3; i++)
    await assert.rejects(hub.transport(savedFeedPath(null)), (err) => err instanceof Error && !(err instanceof BridgeUnavailableError));
  assert.equal(n, 5);
});

test('jobs held for a missing bridge go on when an extension connects, and after no_tab when the tab is back', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const { pacer, hub } = ctx.instagram;
  const held = pacer.request(FEED);
  await ctx.clock.advance(60_000);
  assert.equal(pacer.status().background.queued, 1);
  assert.equal(pacer.status().background.usedHour, 0); // not sent, not counted

  let n = 0;
  const fake = await connect(ctx, {
    respond: () => {
      if (++n === 2) throw new FakeJobError('no_tab');
      return PAGE;
    },
  });
  assert.equal((await held).type, 'ok');

  const second = pacer.request(FEED);
  await ctx.clock.advance(12_000);
  await until(() => n === 2 && !hub.state().tabReady);
  // Less than the 60 s silence limit: the fake's pongs cross a real socket and may land after the clock moved on.
  await ctx.clock.advance(30_000);
  assert.equal(pacer.status().background.queued, 1);
  assert.equal(fake.jobs.length, 2);
  fake.send({ type: 'status', igUserId: '111', tabReady: true });
  assert.equal((await second).type, 'ok');
  assert.equal(fake.jobs.length, 3);
  assert.equal(pacer.status().background.usedHour, 2);
});
