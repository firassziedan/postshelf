import { DEFAULT_LOCK_AFTER, LOCK_AFTER } from '../../../shared/auth.ts';
import type { AuthStatus } from '../../../shared/auth.ts';

// The lock's activity heartbeat (A9) and the page's own idle time (A9a), apart from React so that their timing can be
// tested on a fake clock.

/** At most one activity request this often: the shortest idle limit is 30 minutes, so a minute late costs nothing. */
export const LOCK_ACTIVITY_EVERY_MS = 60_000;

/**
 * What counts as the person being here (A9): the pointer, keys, the wheel, touch, and a playing video, whose
 * `timeupdate` does not bubble and is caught on its way down instead.
 */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'timeupdate'] as const;

/** The longest wait a browser's timer keeps: a longer one runs at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

export type LockActivityDeps = {
  /** `POST /api/auth/activity`. */
  send(): void;
  now(): number;
  /** Whether the page is out of sight: then nobody is at it. */
  hidden(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
};

/**
 * Tells the server the person is here, so that their session does not end while they use the page. Only the person
 * counts, never the page's own polls or event stream: `input()` is called for each pointer, key, wheel or touch event,
 * and while a video plays.
 *
 * Input after a quiet minute is sent at once. Input less than a minute after the last request is sent once, when the
 * minute is up, however much of it there was. Nothing is sent while the page is hidden, not even input that was
 * waiting for its minute.
 */
export function createLockActivity(deps: LockActivityDeps, everyMs = LOCK_ACTIVITY_EVERY_MS) {
  let last = -Infinity;
  let timer: unknown = null;
  let stopped = false;

  const send = () => {
    last = deps.now();
    deps.send();
  };

  return {
    input(): void {
      if (stopped || timer !== null || deps.hidden()) return;
      const wait = last + everyMs - deps.now();
      if (wait <= 0) {
        send();
        return;
      }
      timer = deps.setTimer(() => {
        timer = null;
        if (!deps.hidden()) send();
      }, wait);
    },
    stop(): void {
      stopped = true;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
}

export type IdleLockDeps = Pick<LockActivityDeps, 'now' | 'hidden' | 'setTimer' | 'clearTimer'> & {
  /** Locks the page: a purge, the server not asked. */
  lock(): void;
};

/**
 * The page's own idle time (A9a): `lock` runs once there has been no input for `idleMs`, counted from the latest of its
 * start, the last input and the last heartbeat the server answered with success (see `answered`). Input counts as for
 * the heartbeat: not while the page is hidden, which the server does not hear either. Each wait is checked against the
 * clock as it ends, so a browser that ran it late (a background tab, a Mac asleep) locks at once, and a limit longer
 * than a timer keeps (30 days) is waited for in parts. Input that comes once the limit has passed, before the late
 * wait has run (the first touch of a Mac waking up), locks there and then instead of starting the time again.
 */
export function createIdleLock(deps: IdleLockDeps, idleMs: number) {
  let last = deps.now();
  let timer: unknown = null;
  const wait = () => {
    const left = last + idleMs - deps.now();
    if (left > 0) {
      timer = deps.setTimer(wait, Math.min(left, LONGEST_TIMER_MS));
      return;
    }
    timer = null;
    deps.lock();
  };
  wait();
  return {
    /** Input: the idle time starts again. Returns whether the page is still open: false once this has locked it. */
    input(): boolean {
      if (timer === null) return false;
      if (deps.now() - last >= idleMs) {
        deps.clearTimer(timer);
        timer = null;
        deps.lock();
        return false;
      }
      if (!deps.hidden()) last = deps.now();
      return true;
    },
    /**
     * The server answered a heartbeat with success, just now: it moved its own idle time as it handled it, no later
     * than this, so the idle time counts from now too, whether or not the page is in sight. The page then never locks
     * before the server's session ends, and a status read after the lock says locked: a lock that came sooner would be
     * only a screen, undone by a reload. Nothing once the page has locked, nor for an answer that comes once the limit
     * has passed, like overdue input (a Mac that slept before the page ran the answer): the late wait locks the page.
     */
    answered(): void {
      if (timer !== null && deps.now() - last < idleMs) last = Math.max(last, deps.now());
    },
    stop(): void {
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
}

/**
 * The idle limit this page keeps (A9a), from its lock's status: that of the lock-after in effect (the default when the
 * status names none), while the lock is on and this browser unlocked; null otherwise, when there is nothing to keep.
 */
export function idleLimitOf(status: AuthStatus | null): number | null {
  if (status === null || !status.enabled || !status.unlocked) return null;
  return LOCK_AFTER[status.lockAfter ?? DEFAULT_LOCK_AFTER].idleMs;
}

export type WatchDeps = Omit<LockActivityDeps, 'send'> &
  IdleLockDeps & {
    /** `POST /api/auth/activity`: resolves once the server has answered it with success (2xx), rejects otherwise. */
    send(): Promise<unknown>;
    /** Where input is heard: the window, while capturing, so that nothing on the page stops it on its way. */
    win: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  };

/**
 * While `idleMs` is not null (see idleLimitOf), the heartbeat and the idle lock, both told of the same input on `win`:
 * the idle lock first, since input that comes once the page has locked keeps no session alive. Returns how to stop.
 * With null, nothing runs and nothing is listened to.
 *
 * A heartbeat the server answered with success moves the idle lock's count on to that answer (A9a), unless the answer
 * comes once the limit has passed; one that failed (no answer, a 401, anything else) moves nothing, as the server may
 * not have moved its own: with the server down, the page locks at its last input + the limit.
 *
 * A key that comes once the idle limit has passed is cancelled (A9a). It locks the page, and the lock screen comes and
 * focuses its password field before the key's own default action runs, which would type the key's character there and
 * make the password typed after it wrong. So the key listener is not passive (a passive one cannot cancel); every other
 * listener is, and cancels nothing. A key before the limit is never cancelled.
 */
export function watchLockActivity(idleMs: number | null, deps: WatchDeps): () => void {
  if (idleMs === null) return () => {};
  const idle = createIdleLock(deps, idleMs);
  const heartbeat = createLockActivity({ ...deps, send: () => void deps.send().then(idle.answered, () => {}) });
  const input = (event: Event) => {
    if (idle.input()) heartbeat.input();
    else if (event.type === 'keydown') event.preventDefault();
  };
  const listeners = INPUT_EVENTS.map((type) => ({ type, options: { capture: true, passive: type !== 'keydown' } }));
  for (const { type, options } of listeners) deps.win.addEventListener(type, input, options);
  return () => {
    for (const { type, options } of listeners) deps.win.removeEventListener(type, input, options);
    heartbeat.stop();
    idle.stop();
  };
}
