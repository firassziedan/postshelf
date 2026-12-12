import type { Auth } from './auth.ts';
import { timeout } from './auth.ts';

// What runs as the dashboard opens to this browser: once, or each time it opens after a lock.

/** Runs `run` once, the first time the dashboard is open to this browser (unlocked, or the lock off). */
export function whenOpen(auth: Auth, run: () => void): void {
  if (auth.getSnapshot().status?.unlocked === true) {
    run();
    return;
  }
  const stop = auth.subscribe(() => {
    if (auth.getSnapshot().status?.unlocked !== true) return;
    stop();
    run();
  });
}

/**
 * Runs `run` each time the dashboard opens to this browser: the first time, and again each time it opens after a lock
 * (a login, in this tab). Not while it stays open, nor as a veil lifts. It waits until the app has been on screen
 * (open, and not veiled) for `ms`: what `run` says goes into the app's toast region, which mounts as the app opens,
 * and a screen reader hears only a live region it already knows. A lock or a veil before then holds it back until the
 * app is on screen again. `later` is the tests' clock. Returns how to stop.
 */
export function eachOpen(auth: Auth, run: () => void, ms: number, later = timeout): () => void {
  let open = false;
  /** The dashboard opened, and `run` has not run since. */
  let due = false;
  /** Calls off the wait, while one is running. */
  let callOff: (() => void) | null = null;
  const check = () => {
    const { status, veiled } = auth.getSnapshot();
    const was = open;
    open = status?.unlocked === true;
    if (open && !was) due = true;
    if (!open || veiled) {
      callOff?.();
      callOff = null;
    } else if (due && callOff === null) {
      callOff = later(() => {
        callOff = null;
        due = false;
        run();
      }, ms);
    }
  };
  check();
  const unsubscribe = auth.subscribe(check);
  return () => {
    unsubscribe();
    callOff?.();
    callOff = null;
  };
}
