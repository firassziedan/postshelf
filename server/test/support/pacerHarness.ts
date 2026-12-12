import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import type { BridgeResponse, IgRequestEntry, PacerStatus } from '../../../shared/instagram.ts';
import { createPacer } from '../../src/instagram/pacer.ts';
import type { IgJob, Transport } from '../../src/instagram/pacer.ts';
import { logRequest } from '../../src/instagram/requestLog.ts';
import { createTestDb } from '../helpers.ts';
import { createFakeClock } from './fakeClock.ts';
import type { FakeClock } from './fakeClock.ts';

export const SEC = 1000;
export const MIN = 60 * SEC;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

const API = 'https://www.instagram.com/api/v1/media/1/info/';
const reply = (status: number, body: unknown): BridgeResponse => ({
  status,
  finalUrl: API,
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
export const OK = reply(200, { status: 'ok', items: [] });
export const GONE = reply(404, { message: 'Media not found or unavailable', status: 'fail' });
export const SLOW_DOWN = reply(429, '');
export const CHECKPOINT = reply(400, { message: 'checkpoint_required', status: 'fail' });
export const BROKEN = reply(500, { status: 'fail' });
/** What a request answered with `OK` resolves to. */
export const OK_DATA = { type: 'ok', data: { status: 'ok', items: [] } };

export const bg = (n = 0): IgJob => ({ lane: 'background', kind: 'saved_feed', path: `/api/v1/feed/saved/posts/?count=50&max_id=${n}` });
export const ia = (n = 0): IgJob => ({ lane: 'interactive', kind: 'media_info', path: `/api/v1/media/${n}/info/` });

/** What the scripted transport does on a call: answer (after `ms` of fake time), throw at once, or wait to be aborted. */
export type Answer = BridgeResponse | Error | 'hang';
export type Call = { path: string; start: number; end: number | null; signal: AbortSignal };

/**
 * A pacer over a fake clock and a scripted transport. The script is one answer per call (the last one repeats) or a
 * function of the call number. Each call records when it started and ended and the signal it was given; `maxActive`
 * is the most calls ever running at once. `seen` holds `status()` as it was at each `onChange`.
 */
export function harness(
  script: Answer[] | ((n: number) => Answer),
  opts: { db?: Database; clock?: FakeClock; random?: () => number; ms?: number } = {},
) {
  const db = opts.db ?? createTestDb();
  const clock = opts.clock ?? createFakeClock();
  const calls: Call[] = [];
  let active = 0;
  let maxActive = 0;
  const transport: Transport = async (path, signal) => {
    const call: Call = { path, start: clock.now(), end: null, signal };
    calls.push(call);
    const n = calls.length - 1;
    const answer = typeof script === 'function' ? script(n) : script[Math.min(n, script.length - 1)];
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      if (answer instanceof Error) throw answer;
      if (answer === 'hang')
        await new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      await clock.sleep(opts.ms ?? 500, signal);
      return answer as BridgeResponse;
    } finally {
      active -= 1;
      call.end = clock.now();
    }
  };
  const seen: PacerStatus[] = [];
  const pacer = createPacer({
    db,
    transport,
    clock,
    random: opts.random ?? (() => 0),
    onChange: () => seen.push(pacer.status()),
  });
  return { db, clock, pacer, calls, seen, maxActive: () => maxActive };
}

/** The time between each call's end and the next call's start. */
export const gaps = (calls: Call[]) => calls.slice(1).map((c, i) => c.start - (calls[i].end ?? NaN));

/** The activity log as plain objects, oldest first. */
export const rows = (db: Database): IgRequestEntry[] =>
  (db.prepare('SELECT at, lane, kind, status, outcome, ms FROM ig_requests ORDER BY id').all() as IgRequestEntry[]).map(
    (row) => ({ ...row }),
  );

/** Logs `count` past requests in one transaction, the i-th at `at(i)`. */
export function seed(db: Database, count: number, at: (i: number) => number, over: Partial<IgRequestEntry> = {}): void {
  db.exec('BEGIN');
  for (let i = 0; i < count; i++)
    logRequest(db, { at: at(i), lane: 'background', kind: 'saved_feed', status: 200, outcome: 'ok', ms: 0, ...over });
  db.exec('COMMIT');
}

export type Tracked<T> = { done: boolean; value?: T; error?: unknown };

/** Watches a promise without awaiting it, so a test can check it after moving the fake clock. */
export function track<T>(promise: Promise<T>): Tracked<T> {
  const t: Tracked<T> = { done: false };
  promise.then(
    (value) => Object.assign(t, { done: true, value }),
    (error: unknown) => Object.assign(t, { done: true, error }),
  );
  return t;
}

/** Asserts the tracked promise rejected with `type` and that the error's fields equal `props`. */
export function assertRejected(
  t: Tracked<unknown>,
  type: new (...args: never[]) => Error,
  props: Record<string, unknown> = {},
): void {
  assert.ok(t.done, 'the request has settled');
  assert.ok(t.error instanceof type, `expected ${type.name}, got ${String(t.error)}`);
  for (const [key, want] of Object.entries(props))
    assert.deepEqual((t.error as unknown as Record<string, unknown>)[key], want, key);
}

/** Asserts the tracked promise resolved. */
export function assertAnswered(t: Tracked<unknown>): void {
  assert.ok(t.done, 'the request has settled');
  assert.equal(t.error, undefined);
}
