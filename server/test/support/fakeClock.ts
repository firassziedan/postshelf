import type { Clock } from '../../src/instagram/clock.ts';

/** A clock whose time only moves when a test says so. */
export type FakeClock = Clock & {
  /**
   * Moves time forward by `ms`, waking each sleeper whose deadline falls inside, in deadline order (ties in the order
   * they started sleeping). After each wake-up it lets pending promise callbacks run, so whatever that sleeper starts
   * (another sleep, a request) happens at the right fake time before the next sleeper wakes.
   */
  advance(ms: number): Promise<void>;
  /** How many sleeps are waiting: a test checks it is 0 after `close()`, so nothing outlives the pacer. */
  pending(): number;
};

type Sleeper = { at: number; seq: number; wake: () => void };

/** Lets every promise callback queued so far (and the ones they queue) run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A fake clock starting at `start` (epoch ms, a fixed date by default so tests do not depend on today). */
export function createFakeClock(start = Date.UTC(2026, 9, 25, 12, 0, 0)): FakeClock {
  let now = start;
  let seq = 0;
  const sleepers: Sleeper[] = [];

  const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        sleepers.splice(sleepers.indexOf(sleeper), 1);
        reject(signal?.reason);
      };
      const sleeper: Sleeper = {
        at: now + ms,
        seq: seq++,
        wake: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      sleepers.push(sleeper);
    });
  };

  const advance = async (ms: number): Promise<void> => {
    const target = now + ms;
    await settle();
    for (;;) {
      let next: Sleeper | undefined;
      for (const s of sleepers)
        if (s.at <= target && (next === undefined || s.at < next.at || (s.at === next.at && s.seq < next.seq))) next = s;
      if (next === undefined) break;
      sleepers.splice(sleepers.indexOf(next), 1);
      now = Math.max(now, next.at);
      next.wake();
      await settle();
    }
    now = target;
    await settle();
  };

  return { now: () => now, sleep, advance, pending: () => sleepers.length };
}
