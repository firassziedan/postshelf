// The server's own alias of node:sqlite's Database, which its tsconfig includes and this one does not.
/// <reference path="../../../server/src/node-sqlite.d.ts" />
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { buildTestApp, lockLibrary } from '../../../server/test/helpers.ts';
import { createFakeClock } from '../../../server/test/support/fakeClock.ts';
import { newTab, resetAuthHarness } from '../api/authHarness.ts';
import { pageHidden } from '../lib/pageVisibility.ts';
import { idleLimitOf } from './lockActivity.ts';
import { browserLockEnv, startLockActivity } from './useLockActivity.ts';

// The gate's watch as AuthGate wires it: in the browser (browserLockEnv), and, with the real server, the page's own
// idle lock never coming before the server's (A9a). The effect that starts it in useLockActivity is not run here:
// there is no DOM.

afterEach(resetAuthHarness);

const MINUTE = 60_000;

test("the gate's watch runs on the browser's window, clock and timers, and pageHidden, never a page always in sight (A9)", (t) => {
  // A page always in sight would let a video playing in a background tab keep the session alive for ever.
  assert.equal(browserLockEnv.hidden, pageHidden);
  assert.equal(browserLockEnv.now, Date.now);
  // The window is read as the watch starts, not as the module loads: this test has none, and imported it all the same.
  const scope = globalThis as { window?: unknown };
  const win = new EventTarget();
  scope.window = win;
  try {
    assert.equal(browserLockEnv.win, win);
  } finally {
    delete scope.window;
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ran: string[] = [];
  browserLockEnv.setTimer(() => ran.push('kept'), 1000);
  browserLockEnv.clearTimer(browserLockEnv.setTimer(() => ran.push('called off'), 1000));
  t.mock.timers.tick(999);
  assert.deepEqual(ran, []);
  t.mock.timers.tick(1);
  assert.deepEqual(ran, ['kept'], "the browser's setTimeout and clearTimeout");
});

type App = Awaited<ReturnType<typeof buildTestApp>>['app'];

/** Lets every promise callback queued so far (and the ones they queue) run. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * This browser's `fetch`, bridged to `app.inject` with its session `cookie` and the Host the server accepts, as the
 * browser sends them. While `down()` holds, every request fails as `fetch` does when the server is out of reach.
 * `sent()` lists the requests that reached the server, as "METHOD path". `settled()` waits until every request on its
 * way has been answered, and what the answers start has run.
 */
function bridge(app: App, cookie: string, down: () => boolean = () => false) {
  const sent: string[] = [];
  let onTheirWay = 0;
  globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
    if (down()) throw new TypeError('fetch failed');
    const method = init.method ?? 'GET';
    assert.ok(method === 'GET' || method === 'POST', `${method} ${path} is not bridged`);
    sent.push(`${method} ${path}`);
    onTheirWay += 1;
    try {
      const res = await app.inject({
        method,
        url: path,
        headers: { ...Object.fromEntries(new Headers(init.headers)), host: '127.0.0.1:4317', cookie },
        payload: typeof init.body === 'string' ? init.body : undefined,
      });
      return new Response(res.statusCode === 204 ? null : res.body, { status: res.statusCode });
    } finally {
      onTheirWay -= 1;
    }
  }) as typeof fetch;
  return {
    sent: () => [...sent],
    async settled() {
      do await tick();
      while (onTheirWay > 0);
    },
  };
}

/**
 * The real server (the Fastify app of the server's tests: its guard, /api/auth/status and /api/auth/activity, the
 * sessions table) and the real client (createAuth, and startLockActivity as AuthGate starts it), on one fake clock:
 * the lock on and this browser logged in. `down` says when the server is out of reach.
 */
async function pageAndServer(down?: () => boolean) {
  const clock = createFakeClock();
  const { app, db } = await buildTestApp({ clock });
  const { cookie } = await lockLibrary(db, clock.now());
  const net = bridge(app, cookie, down);
  const { auth } = newTab({ now: clock.now });
  assert.equal(await auth.refresh(), 'read');
  assert.deepEqual(auth.getSnapshot().status, { enabled: true, unlocked: true, lockAfter: '30m' });
  const start = clock.now();
  let lockedAt: number | null = null;
  auth.subscribe(() => {
    if (lockedAt === null && auth.getSnapshot().status?.unlocked === false) lockedAt = clock.now() - start;
  });
  const win = new EventTarget();
  const stop = startLockActivity(idleLimitOf(auth.getSnapshot().status), auth, {
    win,
    now: clock.now,
    hidden: () => false,
    setTimer: (fn, ms) => {
      const callOff = new AbortController();
      clock.sleep(ms, callOff.signal).then(fn, () => {});
      return callOff;
    },
    clearTimer: (callOff) => (callOff as AbortController).abort(),
  });
  /** What the server says of this browser now, asked with its cookie. */
  const serverSays = async () =>
    (await app.inject({ url: '/api/auth/status', headers: { host: '127.0.0.1:4317', cookie } })).json<{ unlocked: boolean }>();
  /** Input at the current time, and the heartbeat it sends, if one goes now, answered. */
  const input = async () => {
    win.dispatchEvent(new Event('pointerdown'));
    await net.settled();
  };
  /** The time passes a second at a time, every heartbeat answered as it goes, until the page's idle lock fires. */
  const untilLocked = async () => {
    while (lockedAt === null && clock.now() - start < 40 * MINUTE) {
      await clock.advance(1000);
      await net.settled();
    }
    return lockedAt;
  };
  /** Stops the watch and closes the server. */
  const end = async () => {
    stop();
    await app.close();
  };
  return { auth, clock, net, input, untilLocked, serverSays, end };
}

test("with the server up, the page's idle lock comes no sooner than the server's: a status read then still says locked (A9a)", async () => {
  const page = await pageAndServer();
  try {
    await page.input(); // at 0 s: the heartbeat goes at once
    await page.clock.advance(30_000);
    await page.input(); // at 30 s: it waits for its minute
    await page.clock.advance(30_000); // the heartbeat goes at 60 s
    await page.net.settled();
    assert.deepEqual(page.net.sent(), ['GET /api/auth/status', 'POST /api/auth/activity', 'POST /api/auth/activity']);
    const lockedAt = await page.untilLocked();
    assert.notEqual(lockedAt, null, 'the page locked itself');
    assert.equal((await page.serverSays()).unlocked, false, `as the page locked (at ${lockedAt} ms), the server had already ended the session`);
    assert.equal(await page.auth.refresh(), 'read');
    assert.equal(page.auth.getSnapshot().status?.unlocked, false, 'and a status read after it leaves the page locked');
    assert.equal(lockedAt, 60_000 + 30 * MINUTE, 'at the answer to the heartbeat at 60 s + the limit');
  } finally {
    await page.end();
  }
});

test('with the server out of reach, the heartbeat moves nothing: the page locks at its last input + the limit (A9a)', async () => {
  let down = false;
  const page = await pageAndServer(() => down);
  try {
    await page.input(); // at 0 s, answered
    await page.clock.advance(30_000);
    await page.input(); // at 30 s
    down = true;
    await page.clock.advance(30_000); // the heartbeat at 60 s fails
    await page.net.settled();
    assert.equal(await page.untilLocked(), 30_000 + 30 * MINUTE);
    down = false;
    assert.equal((await page.serverSays()).unlocked, false, 'its last answer was at 0 s: the session ended at 30 min');
  } finally {
    await page.end();
  }
});
