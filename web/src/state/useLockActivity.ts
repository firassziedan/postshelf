import { useEffect } from 'react';
import type { AuthStatus } from '../../../shared/auth.ts';
import type { Auth } from '../api/auth.ts';
import { api } from '../api/client.ts';
import { pageHidden } from '../lib/pageVisibility.ts';
import { idleLimitOf, watchLockActivity } from './lockActivity.ts';
import type { WatchDeps } from './lockActivity.ts';

/** What the watch is given of the browser: its window, clock and timers, and whether the page is hidden. */
export type LockActivityEnv = Pick<WatchDeps, 'win' | 'now' | 'hidden' | 'setTimer' | 'clearTimer'>;

/**
 * The browser, as the gate's watch is given it: the window input is heard on, the clock, the timers, and whether the
 * page is out of sight, which is `pageHidden`. Never a page always in sight: a video playing in a background tab would
 * then keep the session alive for ever (A9). The window is read as the watch starts, not as this module loads: the
 * tests have none.
 */
export const browserLockEnv: LockActivityEnv = {
  get win() {
    return window;
  },
  now: Date.now,
  hidden: pageHidden,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * The watch the gate keeps while `idleMs` is not null (see idleLimitOf): input on the window is told to the server with
 * `POST /api/auth/activity` (A9), and none for `idleMs` locks the page with the page's own `auth.lock()`, a purge with
 * the server not asked (A9a), never Lock now's logout. Returns how to stop.
 */
export function startLockActivity(idleMs: number | null, auth: Pick<Auth, 'lock'>, env: LockActivityEnv): () => void {
  return watchLockActivity(idleMs, {
    ...env,
    send: () => api.post('/api/auth/activity'),
    lock: () => auth.lock(),
  });
}

/**
 * While the lock is on and this browser unlocked (see lockActivity.ts): keeps the session alive while the person uses
 * the page, with `POST /api/auth/activity` at most once a minute (A9), and locks the page itself with `auth.lock` once
 * nobody has used it for the idle limit of the lock-after in effect (A9a), which covers a page left open while the
 * server is down. That limit counts from the later of the last input and the last heartbeat the server answered with
 * success, so with the server up the page never locks before its session ends. A failed heartbeat is not reported: a
 * LOCKED answer locks the page through the API client, and anything else moves nothing, so the session may end a
 * minute sooner.
 */
export function useLockActivity(status: AuthStatus | null, auth: Auth): void {
  const idleMs = idleLimitOf(status);
  useEffect(() => startLockActivity(idleMs, auth, browserLockEnv), [idleMs, auth]);
}
