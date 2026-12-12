import { setTimeout as sleepFor } from 'node:timers/promises';

/** Time, injectable so tests can run hours of pacing in milliseconds. `sleep` rejects when `signal` aborts. */
export type Clock = { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };

/** The real clock. Its sleeps never keep the process alive. */
export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => sleepFor(ms, undefined, { signal, ref: false }),
};
