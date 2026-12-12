import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { LOCK_AFTER } from '../../../shared/auth.ts';
import type { AuthStatus } from '../../../shared/auth.ts';
import { memoryStorage, open, resetAuthHarness, started } from '../api/authHarness.ts';
import { flush } from '../api/testHarness.ts';
import { LOCK_ACTIVITY_EVERY_MS, createLockActivity, idleLimitOf, watchLockActivity } from './lockActivity.ts';
import { startLockActivity } from './useLockActivity.ts';

// The lock's activity heartbeat (A9) and the page's own idle lock (A9a) on a fake clock with fake timers: nothing here
// waits in real time.

afterEach(resetAuthHarness);

const START = 1_000_000;
const MINUTE = 60_000;

/** The fake clock and timers, and whether the page is hidden. */
function fakeTime() {
  let now = START;
  let hidden = false;
  const timers = new Map<number, { fn: () => void; at: number }>();
  /** Every wait asked for, in ms. */
  const asked: number[] = [];
  let nextTimer = 1;
  /**
   * Moves the clock on by `ms`, running every timer that comes due on the way, in order. One already overdue (after a
   * `jump`) runs late, at once, as a waking browser runs it.
   */
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const [due] = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at);
      if (due === undefined) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].fn();
    }
    now = end;
  };
  /** Moves the clock on by `ms` and runs nothing: a Mac asleep, whose timers have not caught up yet. */
  const jump = (ms: number) => void (now += ms);
  const deps = {
    now: () => now,
    hidden: () => hidden,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextTimer++;
      asked.push(ms);
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
  };
  return { deps, timers, asked, advance, jump, since: () => now - START, hide: (value: boolean) => (hidden = value) };
}

/**
 * A window that hears events, and counts the listeners it holds: one removed only as it was added (type, capture). It
 * also keeps the type of each listener added as not passive, the only kind that can cancel its event.
 */
function countedWindow() {
  const target = new EventTarget();
  const held: { type: string; listener: unknown; capture: boolean }[] = [];
  const cancelling: string[] = [];
  const captures = (options?: boolean | EventListenerOptions) =>
    typeof options === 'boolean' ? options : options?.capture === true;
  const win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = {
    addEventListener(type, listener, options) {
      held.push({ type, listener, capture: captures(options) });
      if (typeof options !== 'object' || options.passive !== true) cancelling.push(type);
      target.addEventListener(type, listener, options);
    },
    removeEventListener(type, listener, options) {
      const at = held.findIndex((h) => h.type === type && h.listener === listener && h.capture === captures(options));
      if (at >= 0) held.splice(at, 1);
      target.removeEventListener(type, listener, options);
    },
  };
  return { win, dispatch: (event: Event) => target.dispatchEvent(event), listening: () => held.length, cancelling };
}

function setup() {
  const time = fakeTime();
  const sent: number[] = [];
  const activity = createLockActivity({ ...time.deps, send: () => sent.push(time.since()) });
  return { activity, sent, timers: time.timers, advance: time.advance, hide: time.hide };
}

/**
 * The whole watch for a page whose status is `status`: input comes as events on its window. Each heartbeat waits for
 * the test to answer it (`answer`); one it never answers is on its way for ever.
 */
function watched(status: AuthStatus | null) {
  const time = fakeTime();
  const { win, dispatch, listening, cancelling } = countedWindow();
  const sent: number[] = [];
  const locks: number[] = [];
  const onTheirWay: { resolve: () => void; reject: (err: Error) => void }[] = [];
  const stop = watchLockActivity(idleLimitOf(status), {
    ...time.deps,
    win,
    send: () => {
      sent.push(time.since());
      return new Promise<void>((resolve, reject) => onTheirWay.push({ resolve, reject }));
    },
    lock: () => locks.push(time.since()),
  });
  /** The server answers every heartbeat on its way, at this moment of the fake clock: with success, or not. */
  const answer = async (ok: boolean) => {
    for (const heartbeat of onTheirWay.splice(0)) {
      if (ok) heartbeat.resolve();
      else heartbeat.reject(new Error('fetch failed'));
    }
    await flush();
  };
  const input = (type = 'pointerdown') => void dispatch(new Event(type));
  /** Input of `type` that a listener may cancel, as a browser's key or pointer can be: whether one did. */
  const cancelled = (type: string) => {
    const event = new Event(type, { cancelable: true });
    dispatch(event);
    return event.defaultPrevented;
  };
  return { ...time, sent, locks, stop, input, answer, cancelled, listening, cancelling };
}

const lockOn = (lockAfter?: AuthStatus['lockAfter']): AuthStatus => ({ enabled: true, unlocked: true, lockAfter });

test('with the lock on, the page locks itself once nobody has used it for the idle limit, not a millisecond before', () => {
  const w = watched(lockOn('30m'));
  w.advance(30 * MINUTE - 1);
  assert.deepEqual(w.locks, [], 'a millisecond short of the limit');
  w.advance(1);
  assert.deepEqual(w.locks, [30 * MINUTE], 'on the limit');
  assert.deepEqual(w.sent, [], 'and it asks the server nothing: it is a lock, not a logout');
  assert.equal(w.timers.size, 0, 'nothing left waiting');
});

test('input starts the idle time again, every kind the heartbeat counts, a playing video included', () => {
  const w = watched(lockOn('30m'));
  for (const [i, type] of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'timeupdate'].entries()) {
    w.advance(20 * MINUTE);
    w.input(type);
    assert.deepEqual(w.locks, [], `${type} (${i}): still open`);
  }
  assert.equal(w.sent.length > 0, true, 'the same input keeps the session alive too');
  w.advance(30 * MINUTE - 1);
  assert.deepEqual(w.locks, [], 'counted from the last input');
  w.advance(1);
  assert.deepEqual(w.locks, [6 * 20 * MINUTE + 30 * MINUTE]);
});

test('input while the page is hidden does not count, as the server does not hear it either', () => {
  const w = watched(lockOn('30m'));
  w.advance(10 * MINUTE);
  w.hide(true);
  w.input('timeupdate'); // a video playing in a background tab
  w.advance(20 * MINUTE);
  assert.deepEqual(w.locks, [30 * MINUTE]);
});

test('input that comes once the limit has passed, before the late wait has run (a Mac waking), locks there and then', () => {
  const w = watched(lockOn('30m'));
  w.advance(10 * MINUTE);
  w.input();
  w.jump(2 * 60 * MINUTE); // asleep two hours: the wait has not run yet, and the first touch comes before it does
  w.input('pointermove');
  const at = 10 * MINUTE + 2 * 60 * MINUTE;
  assert.deepEqual(w.locks, [at], 'locked by that input, not timed again from it');
  assert.deepEqual(w.sent, [10 * MINUTE], 'and no heartbeat for it: that input keeps no session alive');
  assert.equal(w.timers.size, 0, 'nothing left waiting');
  w.advance(60 * MINUTE);
  w.input();
  assert.deepEqual([w.locks, w.sent], [[at], [10 * MINUTE]], 'once only, and nothing sent after it');

  const edge = watched(lockOn('30m'));
  edge.jump(30 * MINUTE - 1);
  edge.input();
  assert.deepEqual(edge.locks, [], 'a millisecond short of the limit, input still counts');
  edge.jump(30 * MINUTE);
  edge.input();
  assert.deepEqual(edge.locks, [60 * MINUTE - 1], 'on the limit, it locks');
});

test('the key that locks a waking page is cancelled, so it types nothing into the lock screen it brings (A9a)', () => {
  // The lock screen focuses its password field before the key's own default action runs: that would type the key's
  // character into it, and a password begun with it is wrong.
  const w = watched(lockOn('30m'));
  w.jump(30 * MINUTE); // asleep past the limit: the wait has not run yet
  assert.equal(w.cancelled('keydown'), true);
  assert.deepEqual(w.locks, [30 * MINUTE], 'locked once, by that key');
  assert.deepEqual(w.cancelling, ['keydown'], 'only the key listener can cancel: every other one stays passive');
});

test('a key before the limit is never cancelled, nor is input of any other kind, even the input that locks', () => {
  const w = watched(lockOn('30m'));
  w.jump(30 * MINUTE - 1);
  assert.equal(w.cancelled('keydown'), false, 'a millisecond short of the limit');
  assert.deepEqual(w.locks, []);
  w.advance(10 * MINUTE);
  assert.equal(w.cancelled('keydown'), false, 'and in the idle time it started again');
  assert.deepEqual(w.locks, []);

  for (const type of ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'timeupdate']) {
    const other = watched(lockOn('30m'));
    other.jump(30 * MINUTE);
    assert.equal(other.cancelled(type), false, type);
    assert.deepEqual(other.locks, [30 * MINUTE], `${type} locks all the same`);
  }
});

test('the idle limit is the lock-after in effect, the default when the status names none', () => {
  assert.equal(idleLimitOf(lockOn('8h')), LOCK_AFTER['8h'].idleMs);
  assert.equal(idleLimitOf(lockOn()), LOCK_AFTER['30m'].idleMs);
  const w = watched(lockOn('8h'));
  w.advance(8 * 60 * MINUTE - 1);
  assert.deepEqual(w.locks, []);
  w.advance(1);
  assert.deepEqual(w.locks, [8 * 60 * MINUTE]);
});

test('30 days is waited for in parts no browser timer cuts short, and still locks on the limit', () => {
  const w = watched(lockOn('30d'));
  const limit = LOCK_AFTER['30d'].idleMs;
  assert.ok(limit > 2 ** 31 - 1, 'longer than a timer keeps: one that long would run at once');
  assert.ok(w.asked.every((ms) => ms <= 2 ** 31 - 1));
  w.advance(limit - 1);
  assert.deepEqual(w.locks, []);
  w.advance(1);
  assert.deepEqual(w.locks, [limit]);
  assert.ok(w.asked.every((ms) => ms <= 2 ** 31 - 1), `waits asked: ${w.asked}`);
});

test('nothing runs while the lock is off, or before the status is known, or while this browser is locked out', () => {
  const statuses: (AuthStatus | null)[] = [
    { enabled: false, unlocked: true, lockAfter: '30m' },
    null,
    { enabled: true, unlocked: false },
  ];
  for (const status of statuses) {
    assert.equal(idleLimitOf(status), null);
    const w = watched(status);
    assert.equal(w.listening(), 0, `${JSON.stringify(status)}: nothing listened to`);
    w.input();
    w.advance(31 * 24 * 60 * MINUTE);
    w.input();
    assert.deepEqual([w.asked, w.sent, w.locks], [[], [], []], JSON.stringify(status));
  }
});

test('stopping the watch stops both: no lock, no request, nothing listened to', () => {
  const w = watched(lockOn('30m'));
  assert.equal(w.listening(), 6, 'the pointer, keys, the wheel, touch and a playing video');
  w.input();
  w.advance(10_000);
  w.input(); // a heartbeat waits for its minute
  assert.equal(w.timers.size, 2);
  w.stop();
  assert.equal(w.timers.size, 0);
  assert.equal(w.listening(), 0, 'every listener taken off the window, as it was put on');
  w.advance(60 * MINUTE);
  w.input();
  assert.deepEqual([w.sent, w.locks], [[0], []]);
});

test('a heartbeat answered at 60 s, after input at 0 s and 30 s, puts the lock at 60 s + the limit, not 30 s + it (A9a)', async () => {
  // The server moved its own idle time as it handled that heartbeat, no later than its answer. A page that locked at
  // 30 s + the limit would show a lock screen that a reload undoes: the session still lives on for 30 s.
  const w = watched(lockOn('30m'));
  w.input(); // at 0 s: sent at once
  await w.answer(true);
  w.advance(30_000);
  w.input(); // at 30 s: it waits for its minute
  w.advance(30_000);
  assert.deepEqual(w.sent, [0, 60_000], 'the heartbeat goes at 60 s');
  await w.answer(true);
  w.advance(30 * MINUTE - 1);
  assert.deepEqual(w.locks, [], 'not at 30 s + the limit, nor until a millisecond short of 60 s + it');
  w.advance(1);
  assert.deepEqual(w.locks, [60_000 + 30 * MINUTE]);
  assert.equal(w.timers.size, 0, 'nothing left waiting');
});

test('a heartbeat that fails moves nothing: the lock stays at the last input + the limit', async () => {
  // A network error, a 401, anything but a success: the server may not have moved its idle time at all.
  for (const ok of [false, true]) {
    const w = watched(lockOn('30m'));
    w.input();
    w.advance(30_000);
    w.input();
    w.advance(30_000); // the heartbeat goes at 60 s
    await w.answer(ok);
    const at = (ok ? 60_000 : 30_000) + 30 * MINUTE;
    w.advance(at - 60_000 - 1);
    assert.deepEqual(w.locks, [], `${ok ? 'answered' : 'failed'}: a millisecond short`);
    w.advance(1);
    assert.deepEqual(w.locks, [at], ok ? 'answered: the lock moved' : 'failed: nothing moved');
  }
});

test('with every heartbeat failing (the server down), the page locks at its last input + the limit', async () => {
  // Against every heartbeat answered (the server up), which puts it at the last answer + the limit.
  for (const ok of [false, true]) {
    const w = watched(lockOn('30m'));
    for (let i = 0; i <= 15; i++) {
      w.input(); // every 10 s, up to 150 s
      await w.answer(ok);
      w.advance(10_000);
    }
    w.advance(20_000); // at 180 s, the heartbeat for the input since 120 s
    await w.answer(ok);
    assert.deepEqual(w.sent, [0, 60_000, 120_000, 180_000]);
    const at = (ok ? 180_000 : 150_000) + 30 * MINUTE;
    w.advance(at - 180_000 - 1);
    assert.deepEqual(w.locks, [], `${ok ? 'up' : 'down'}: a millisecond short`);
    w.advance(1);
    assert.deepEqual(w.locks, [at], ok ? 'up: at the last answer + the limit' : 'down: at the last input + the limit');
  }
});

test('a heartbeat answered once the limit has passed (a Mac waking) moves nothing: the late wait locks the page (A9a)', async () => {
  // The computer slept after the server handled the heartbeat, before the page ran its answer, which on waking runs before
  // the late wait. The server's session is over by then: a new wait would keep the library on screen for a full limit.
  for (const asleep of [2 * 60 * MINUTE, 30 * MINUTE]) {
    const w = watched(lockOn('30m'));
    w.input(); // at 0 s: its heartbeat goes at once
    w.jump(asleep); // two hours, or just the limit: neither the answer nor the wait has run yet
    await w.answer(true);
    w.advance(0); // the late wait runs
    assert.deepEqual(w.locks, [asleep], `${asleep} ms: locked as the late wait runs, not timed again from the answer`);
    w.advance(60 * MINUTE);
    assert.deepEqual([w.locks, w.timers.size], [[asleep], 0], `${asleep} ms: once only, nothing left waiting`);
  }
});

test('the idle time counts from when the answer came, however late, up to a millisecond short of the limit (A9a)', async () => {
  // A slow server's answer: it may have handled the heartbeat just before answering, so its session lasts until the
  // answer + the limit. A check tighter than the limit would lock sooner, a lock that a status read undoes (only a
  // screen). The other side of the limit is the test above.
  for (const late of [20_000, 5 * MINUTE, 30 * MINUTE - 1]) {
    const w = watched(lockOn('30m'));
    w.input(); // at 0 s: its heartbeat goes at once
    w.jump(late); // its answer comes this late; the wait, due on the limit, has not run yet
    await w.answer(true);
    w.advance(0); // what is due runs
    assert.deepEqual(w.locks, [], `${late} ms late: no lock then`);
    w.advance(30 * MINUTE - 1);
    assert.deepEqual(w.locks, [], `${late} ms late: not from when it went, nor a millisecond short of the answer + the limit`);
    w.advance(1);
    assert.deepEqual(w.locks, [late + 30 * MINUTE], `${late} ms late: at the answer + the limit`);
  }
});

test('a heartbeat answered after the page was hidden still moves the lock: the server moved its own idle time (A9a)', async () => {
  const w = watched(lockOn('30m'));
  w.input(); // at 0 s: sent at once
  await w.answer(true);
  w.advance(30_000);
  w.input(); // at 30 s: it waits for its minute
  w.advance(30_000);
  w.hide(true); // the heartbeat went at 60 s, and the tab is hidden before its answer comes
  await w.answer(true);
  assert.deepEqual(w.sent, [0, 60_000]);
  w.advance(30 * MINUTE - 1);
  assert.deepEqual(w.locks, [], 'not at 30 s + the limit');
  w.advance(1);
  assert.deepEqual(w.locks, [60_000 + 30 * MINUTE]);
});

test('an answer that comes once the page has locked, or once the watch has stopped, changes nothing', async () => {
  const w = watched(lockOn('30m'));
  w.input(); // sent at 0 s, answered only after the lock
  w.advance(30 * MINUTE);
  assert.deepEqual(w.locks, [30 * MINUTE]);
  await w.answer(true);
  w.advance(60 * MINUTE);
  assert.deepEqual([w.locks, w.timers.size], [[30 * MINUTE], 0], 'no second lock, nothing waiting');

  const stopped = watched(lockOn('30m'));
  stopped.input();
  stopped.stop();
  await stopped.answer(true);
  stopped.advance(60 * MINUTE);
  assert.deepEqual([stopped.locks, stopped.timers.size], [[], 0]);
});

test("the gate's watch locks with the page's lock: a purge, no logout and no request, so the session itself is not ended (A9a)", async () => {
  const browser = memoryStorage();
  const { server, auth, forgotten } = await started(open({ lockAfter: '30m' }), { browser });
  const time = fakeTime();
  const { win } = countedWindow();
  const stop = startLockActivity(idleLimitOf(auth.getSnapshot().status), auth, { ...time.deps, win });
  const before = server.log().length;
  try {
    time.advance(30 * MINUTE - 1);
    assert.equal(auth.getSnapshot().status?.unlocked, true, 'not before the limit');
    time.advance(1);
    assert.equal(auth.getSnapshot().status?.unlocked, false, 'locked on the limit');
    assert.ok(forgotten(), 'and purged');
    await flush();
    assert.deepEqual(server.log().slice(before), [], 'the server is not asked: no logout, no status read');
    assert.deepEqual([auth.getSnapshot().logoutOwed, browser.items.size], [false, 0], 'and no logout is owed');
  } finally {
    stop();
  }
});

test('nothing is sent without input, however long the page stays open', () => {
  const s = setup();
  s.advance(10 * LOCK_ACTIVITY_EVERY_MS);
  assert.deepEqual(s.sent, []);
  assert.equal(s.timers.size, 0);
});

test('the first input is sent at once, then at most one request a minute while input goes on', () => {
  const s = setup();
  assert.equal(LOCK_ACTIVITY_EVERY_MS, 60_000);
  s.activity.input();
  assert.deepEqual(s.sent, [0], 'at once');
  for (let i = 0; i < 180; i++) {
    s.advance(1000); // a key or the pointer every second for three minutes
    s.activity.input();
  }
  assert.deepEqual(s.sent, [0, 60_000, 120_000, 180_000]);
});

test('the minute is exact: input a millisecond short of it waits, input on it or after it is sent at once', () => {
  const s = setup();
  s.activity.input();
  s.advance(LOCK_ACTIVITY_EVERY_MS - 1);
  s.activity.input();
  assert.deepEqual(s.sent, [0], 'one millisecond short: not yet');
  assert.equal(s.timers.size, 1, 'it waits for the boundary');
  s.advance(1);
  assert.deepEqual(s.sent, [0, LOCK_ACTIVITY_EVERY_MS], 'sent on the boundary itself');
  assert.equal(s.timers.size, 0);

  s.advance(LOCK_ACTIVITY_EVERY_MS); // a whole minute since the last request, with nothing waiting
  s.activity.input();
  assert.deepEqual(s.sent, [0, LOCK_ACTIVITY_EVERY_MS, 2 * LOCK_ACTIVITY_EVERY_MS], 'on the minute: at once');
  assert.equal(s.timers.size, 0, 'with no timer, not even one of 0 ms');
});

test('input during the wait is sent once, at the boundary', () => {
  const s = setup();
  s.activity.input();
  for (let i = 0; i < 3; i++) {
    s.advance(10_000); // at 10, 20 and 30 s
    s.activity.input();
  }
  assert.deepEqual(s.sent, [0], 'nothing more before the minute is up');
  assert.equal(s.timers.size, 1, 'one request waits for the boundary');
  s.advance(30_000);
  assert.deepEqual(s.sent, [0, 60_000], 'one request for all three, at the boundary');
  s.advance(10 * LOCK_ACTIVITY_EVERY_MS);
  assert.deepEqual(s.sent, [0, 60_000], 'and nothing after it without new input');
});

test('input after a quiet spell is sent at once', () => {
  const s = setup();
  s.activity.input();
  s.advance(5 * LOCK_ACTIVITY_EVERY_MS);
  s.activity.input();
  assert.deepEqual(s.sent, [0, 5 * LOCK_ACTIVITY_EVERY_MS]);
});

test('nothing is sent while the page is hidden, not even input waiting for the boundary', () => {
  const s = setup();
  s.hide(true);
  s.activity.input();
  s.advance(LOCK_ACTIVITY_EVERY_MS);
  assert.deepEqual(s.sent, [], 'input while hidden is not activity');
  assert.equal(s.timers.size, 0);

  s.hide(false);
  s.activity.input();
  s.advance(10_000);
  s.activity.input(); // waits for the boundary
  s.hide(true);
  s.advance(LOCK_ACTIVITY_EVERY_MS);
  assert.deepEqual(s.sent, [LOCK_ACTIVITY_EVERY_MS], 'hidden at the boundary: the waiting input is not sent');

  s.hide(false);
  s.activity.input();
  assert.deepEqual(s.sent, [LOCK_ACTIVITY_EVERY_MS, 2 * LOCK_ACTIVITY_EVERY_MS + 10_000], 'shown again, input counts again');
});

test('stop calls off a waiting request, and input after it sends nothing', () => {
  const s = setup();
  s.activity.input();
  s.advance(10_000);
  s.activity.input();
  assert.equal(s.timers.size, 1);
  s.activity.stop();
  assert.equal(s.timers.size, 0);
  s.advance(5 * LOCK_ACTIVITY_EVERY_MS);
  s.activity.input();
  assert.deepEqual(s.sent, [0]);
});
