import type { Database } from 'node:sqlite';
import type { BridgeResponse, IgRequestEntry, IgRequestKind, Lane } from '../../../shared/instagram.ts';
import type { PacerStatus, PauseState } from '../../../shared/instagram.ts';
import { classifyResponse, hardStopReason } from './classify.ts';
import type { IgOutcome } from './classify.ts';
import { systemClock } from './clock.ts';
import type { Clock } from './clock.ts';
import { BridgeUnavailableError, IgHardStopError, IgRequestError, IgUnavailableError } from './errors.ts';
import { PACING, REQUEST_LOG_RETENTION_MS } from './limits.ts';
import { countSince, logRequest, oldestSince, pruneRequestLog, rateLimitStreak, recentRequests } from './requestLog.ts';

/**
 * Runs one GET in the user's Chrome and hands back Instagram's raw answer. It throws `BridgeUnavailableError` when the
 * bridge cannot run the job, and it must give up promptly when `signal` aborts.
 */
export type Transport = (path: string, signal: AbortSignal) => Promise<BridgeResponse>;

export type IgJob = { lane: Lane; kind: IgRequestKind; path: string };
export type IgResult = { type: 'ok'; data: unknown } | { type: 'unavailable'; reason: string };
type PacerDeps = { db: Database; transport: Transport; clock?: Clock; random?: () => number; onChange?: () => void };

/**
 * The only way to Instagram's API (spec §8.3). `request` resolves with the answer, or rejects with
 * `IgUnavailableError` (not sent now, with a reason), `IgHardStopError` (Instagram stopped everything) or
 * `IgRequestError` (no proper answer, out of retries).
 */
export type Pacer = {
  request(job: IgJob, signal?: AbortSignal): Promise<IgResult>;
  /** The user is using the viewer: the interactive lane stays open for `PACING.interactive.idleMs`. */
  noteActivity(): void;
  /** The Pause switch (kind `user`). It never replaces a hard stop or a rate-limit pause. */
  pause(reason?: string): void;
  /** Same effects as a hard-stop answer, with `reason` as the banner's sentence. The bridge calls it. */
  hardStop(reason: string): void;
  /** Clears any pause. A 429 wait still running is kept. */
  resume(): void;
  /** The bridge can run jobs again: background jobs held for it go on. */
  wake(): void;
  status(): PacerStatus;
  /** Rejects every job with `cancelled`, aborts the one in flight and stops; nothing runs or notifies afterwards. */
  close(): void;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LANES: readonly Lane[] = ['interactive', 'background'];
const KINDS: ReadonlySet<string> = new Set<IgRequestKind>(['saved_feed', 'media_info', 'probe']);
const BUDGETS: Readonly<Record<Lane, readonly (readonly [span: number, cap: number])[]>> = {
  interactive: [[DAY, PACING.interactive.perDay]],
  background: [[HOUR, PACING.background.perHour], [DAY, PACING.background.perDay]],
};
const PAUSE_KEY = 'ig.pause';
const SAVE_PAUSE =
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
const SEVERITY: Readonly<Record<PauseState['kind'], number>> = { user: 0, rate_limit: 1, hard_stop: 2 };
const USER_PAUSE = 'Paused by you.';
const RATE_LIMIT_PAUSE = 'Instagram asked to slow down three times in a row. Wait a while, then press Resume.';
const UNREADABLE_PAUSE = 'Instagram requests were paused before the app restarted. Press Resume to continue.';
const BREAKDOWN_PAUSE = 'The app could not record its Instagram requests, so it stopped them. Restart it, then press Resume.';

/** How long every lane waits after the `streak`-th 429 in a row: doubling from `firstMs`, capped at `maxMs`. */
const backoffWait = (streak: number) => Math.min(PACING.backoff.firstMs * 2 ** (streak - 1), PACING.backoff.maxMs);

type Job = IgJob & {
  signal: AbortSignal | undefined;
  resolve: (result: IgResult) => void;
  reject: (error: Error) => void;
  onAbort: () => void;
  retriesUsed: number;
  notBefore: number; // a background retry does not start before this (epoch ms)
  done: boolean;
};

/**
 * The one request on its way. It is concluded (logged once, its job settled) when the transport answers or when it is
 * given up, whichever comes first, but the slot stays taken until the transport's promise settles.
 */
type Flight = { job: Job; startedAt: number; signal: AbortController; timeout: AbortController; concluded: boolean };
type Settled = { response: BridgeResponse } | { error: unknown };

/** The saved pause, or a hard stop when it is there but unreadable: a damaged setting must not resume requests. */
function readPause(db: Database, now: number): PauseState | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(PAUSE_KEY) as { value: string } | undefined;
  if (row === undefined) return null;
  try {
    const { kind, reason, at } = JSON.parse(row.value) as Partial<PauseState>;
    const known = kind === 'user' || kind === 'hard_stop' || kind === 'rate_limit';
    if (known && typeof reason === 'string' && typeof at === 'number') return { kind, reason, at };
  } catch {
    // Unreadable: stay paused, below.
  }
  return { kind: 'hard_stop', reason: UNREADABLE_PAUSE, at: now };
}

/**
 * One scheduler over two FIFO queues, strictly one request at a time. The interactive queue goes first whenever it has
 * work. Before each send, every condition is checked again from the request log and the current state: the gap after
 * the previous request's end (drawn once per lane per request, so a re-check never shortens it), the 429 hold, the
 * budget, the idle lane, the bridge, a pause. Each state change re-runs the scheduler, which sends now or sleeps until
 * the earliest moment something can go. `onChange` runs after every change.
 */
export function createPacer(deps: PacerDeps): Pacer {
  const { db, transport } = deps;
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? Math.random;
  const queues: Record<Lane, Job[]> = { interactive: [], background: [] };
  let flight: Flight | null = null;
  let wakeTimer: AbortController | null = null;
  let pause = readPause(db, clock.now());
  let backoffUntil: number | null = null;
  let streak = 0; // 429s in a row; only an `ok` answer resets it
  let lastActivity: number | null = null;
  let lastEnd: number | null = null;
  let drawnGaps: Partial<Record<Lane, number>> = {};
  let bridgeDown = false;
  let closed = false;
  let dirty = false;

  pruneRequestLog(db, clock.now() - REQUEST_LOG_RETENTION_MS);
  const newest = recentRequests(db, 1)[0];
  if (newest !== undefined) {
    lastEnd = newest.at + newest.ms;
    // A restart neither shortens the doubled 429 wait nor resets the count to the pause (P31a). A pause the third
    // 429 already caused was read with the settings above and stays as it is.
    streak = rateLimitStreak(db);
    if (streak > 0) backoffUntil = lastEnd + backoffWait(streak);
  }

  const touch = () => {
    dirty = true;
  };
  const notify = () => {
    if (!dirty || closed) return;
    dirty = false;
    try {
      deps.onChange?.();
    } catch (err) {
      console.error('Instagram pacer: a status listener failed:', err);
    }
  };
  /** Every entry point ends here: decide what goes next, then tell the listener. */
  const settleDown = () => {
    schedule();
    notify();
  };

  const isOpen = (now: number) => lastActivity !== null && now < lastActivity + PACING.interactive.idleMs;

  /** When `lane` gets a request back if its budget is used up now, or null while it has budget left. */
  function budgetResetAt(lane: Lane, now: number): number | null {
    let reset: number | null = null;
    for (const [span, cap] of BUDGETS[lane]) {
      if (countSince(db, lane, now - span) < cap) continue;
      // Over the cap (only possible after a clock change) this is early; the next check waits again.
      const freed = (oldestSince(db, lane, now - span) ?? now) + span;
      reset = Math.max(reset ?? freed, freed);
    }
    return reset;
  }

  /** The earliest start for `lane` after the previous request's end. */
  function gapEnd(lane: Lane): number {
    if (lastEnd === null) return -Infinity;
    let gap = drawnGaps[lane];
    if (gap === undefined) {
      const { minGapMs, maxGapMs } = PACING[lane];
      const r = random();
      // A broken random source gets the longest gap, never a shorter one.
      const u = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 1;
      gap = drawnGaps[lane] = Math.ceil(minGapMs + u * (maxGapMs - minGapMs));
    }
    return lastEnd + gap;
  }

  /** Why an interactive job cannot go now: the lane only works for a user who is there, right away. */
  function interactiveRefusal(now: number): IgUnavailableError | null {
    if (bridgeDown) return new IgUnavailableError('not_connected');
    if (!isOpen(now)) return new IgUnavailableError('idle');
    if (backoffUntil !== null && now < backoffUntil) return new IgUnavailableError('rate_limited', backoffUntil);
    const reset = budgetResetAt('interactive', now);
    return reset === null ? null : new IgUnavailableError('budget', reset);
  }

  /** Settles a job once; later answers or errors for it are ignored. */
  function settle(job: Job, outcome: { result: IgResult } | { error: Error }): void {
    if (job.done) return;
    job.done = true;
    job.signal?.removeEventListener('abort', job.onAbort);
    if ('result' in outcome) job.resolve(outcome.result);
    else job.reject(outcome.error);
    touch();
  }
  const fail = (job: Job, error: Error) => settle(job, { error });

  function dropQueued(reason: 'paused' | 'cancelled'): void {
    for (const lane of LANES) for (const job of queues[lane].splice(0)) fail(job, new IgUnavailableError(reason));
  }

  /** Stops every lane. A pause never replaces a more serious one, so a hard stop's reason stays on screen. */
  function stop(next: PauseState): void {
    if (pause === null || SEVERITY[next.kind] > SEVERITY[pause.kind]) {
      pause = next;
      try {
        db.prepare(SAVE_PAUSE).run(PAUSE_KEY, JSON.stringify(next));
      } catch (err) {
        console.error('Instagram pacer: could not save the pause; it holds until the app stops:', err);
      }
      touch();
    }
    dropQueued('paused');
  }

  /** The log or settings failed: requests could no longer be counted, so none may be sent. */
  function breakdown(err: unknown, job?: Job): void {
    console.error('Instagram pacer: stopping all requests:', err);
    stop({ kind: 'hard_stop', reason: BREAKDOWN_PAUSE, at: clock.now() });
    if (job !== undefined) fail(job, new IgHardStopError(pause?.reason ?? BREAKDOWN_PAUSE));
  }

  /** Puts a background job back at the head of its queue, unless requests stopped meanwhile. */
  function retryLater(job: Job, notBefore: number): void {
    if (closed || pause !== null) return fail(job, new IgUnavailableError(closed ? 'cancelled' : 'paused'));
    job.notBefore = notBefore;
    queues.background.unshift(job);
    touch();
  }

  /** A 429: every lane waits, twice as long as the last one up to the cap, and the third in a row pauses. */
  function noteRateLimit(at: number): void {
    streak += 1;
    backoffUntil = Math.max(backoffUntil ?? 0, at + backoffWait(streak));
    touch();
    if (streak >= PACING.backoff.pauseAfter) stop({ kind: 'rate_limit', reason: RATE_LIMIT_PAUSE, at });
  }

  /** No proper answer: a background job gets its retries, each `firstMs` after the last end; interactive gives up. */
  function transientFailure(job: Job, reason: string, at: number): void {
    if (job.lane === 'background' && job.retriesUsed < PACING.transientRetries) {
      job.retriesUsed += 1;
      retryLater(job, at + PACING.backoff.firstMs);
    } else fail(job, new IgRequestError(reason));
  }

  function answer(job: Job, outcome: IgOutcome, at: number): void {
    switch (outcome.type) {
      case 'ok':
        streak = 0;
        return settle(job, { result: { type: 'ok', data: outcome.data } });
      case 'unavailable':
        return settle(job, { result: { type: 'unavailable', reason: outcome.reason } });
      case 'hard_stop': {
        const words = hardStopReason(outcome.reason);
        stop({ kind: 'hard_stop', reason: words, at });
        return fail(job, new IgHardStopError(words));
      }
      case 'rate_limited':
        noteRateLimit(at);
        if (pause !== null) return fail(job, new IgUnavailableError('paused'));
        if (job.lane === 'background') return retryLater(job, job.notBefore);
        return fail(job, new IgUnavailableError('rate_limited', backoffUntil));
      case 'transient':
        return transientFailure(job, outcome.reason, at);
    }
  }

  function record(f: Flight, status: number, outcome: IgRequestEntry['outcome'], now: number): void {
    logRequest(db, { at: f.startedAt, lane: f.job.lane, kind: f.job.kind, status, outcome, ms: now - f.startedAt });
    touch();
  }

  /** The transport settled first: log and act on its answer. False when the request was certainly never sent. */
  function conclude(f: Flight, settled: Settled): boolean {
    f.concluded = true;
    f.timeout.abort();
    const { job } = f;
    const now = clock.now();
    if ('response' in settled) {
      const outcome = classifyResponse(settled.response);
      record(f, settled.response.status, outcome.type, now);
      answer(job, outcome, now);
    } else if (settled.error instanceof BridgeUnavailableError && settled.error.reason !== 'timeout') {
      // Not sent (P30): not logged or counted. The background job keeps its place until wake().
      bridgeDown = true; // fail() and retryLater() below mark the change
      if (job.lane === 'interactive') fail(job, new IgUnavailableError('not_connected'));
      else retryLater(job, job.notBefore);
      return false;
    } else {
      // Anything else may have reached Instagram (P30): it counts, as a request that got no answer.
      record(f, 0, 'timeout', now);
      transientFailure(job, 'timeout', now);
    }
    return true;
  }

  /** The request is given up before the transport answered. It may have been sent, so it is logged and counted. */
  function abortFlight(f: Flight, cause: 'timeout' | 'cancelled' | 'hard_stop', reason?: string): void {
    if (f.concluded) return;
    f.concluded = true;
    f.timeout.abort();
    const now = clock.now();
    try {
      record(f, 0, cause === 'hard_stop' ? 'hard_stop' : 'timeout', now);
      if (cause === 'hard_stop') fail(f.job, new IgHardStopError(reason ?? pause?.reason ?? BREAKDOWN_PAUSE));
      else if (cause === 'timeout') transientFailure(f.job, 'timeout', now);
      else fail(f.job, new IgUnavailableError('cancelled'));
    } catch (err) {
      breakdown(err, f.job);
    }
    f.signal.abort();
  }

  /**
   * What the transport hands back after its request was given up (and logged as a timeout). Through PostShelf Bridge that is
   * never an answer: giving a request up aborts its transport, and the hub drops a job once it is aborted, so a late
   * 429 or hard stop never reaches here. The next request meets the same answer from Instagram and acts on it then (and
   * PostShelf Bridge's 25 s fetch limit, P37, keeps answers inside the 30 s the pacer waits). Only a transport that answers
   * anyway gets its stop or slow-down applied here, in memory.
   */
  function lateAnswer(settled: Settled): void {
    const outcome = 'response' in settled ? classifyResponse(settled.response) : null;
    const now = clock.now();
    if (outcome?.type === 'hard_stop') stop({ kind: 'hard_stop', reason: hardStopReason(outcome.reason), at: now });
    else if (outcome?.type === 'rate_limited') noteRateLimit(now);
  }

  function launch(job: Job): void {
    queues[job.lane].shift();
    const [signal, timeout] = [new AbortController(), new AbortController()];
    const f: Flight = { job, startedAt: clock.now(), signal, timeout, concluded: false };
    flight = f;
    touch();
    const onTimeout = () => {
      abortFlight(f, 'timeout');
      notify();
    };
    clock.sleep(PACING.requestTimeoutMs, f.timeout.signal).then(onTimeout, () => {});
    void fly(f);
  }

  async function fly(f: Flight): Promise<void> {
    let settled: Settled;
    try {
      settled = { response: await transport(f.job.path, f.signal.signal) };
    } catch (error) {
      settled = { error };
    }
    if (closed) return;
    let sent = true;
    try {
      if (f.concluded) lateAnswer(settled);
      else sent = conclude(f, settled);
    } catch (err) {
      breakdown(err, f.job);
    }
    flight = null;
    if (sent) {
      lastEnd = clock.now();
      drawnGaps = {};
    }
    touch();
    settleDown();
  }

  /** What goes next and when, rejecting the interactive jobs that cannot go at all. */
  function nextStep(now: number): { job: Job; at: number } | null {
    if (pause !== null) return null; // stop() already rejected the queues, and request() refuses while paused
    for (let job = queues.interactive[0]; job !== undefined; job = queues.interactive[0]) {
      const refusal = interactiveRefusal(now);
      if (refusal === null) return { job, at: gapEnd('interactive') };
      queues.interactive.shift();
      fail(job, refusal);
    }
    const job = queues.background[0];
    if (job === undefined || bridgeDown) return null;
    const held = Math.max(backoffUntil ?? -Infinity, budgetResetAt('background', now) ?? -Infinity, job.notBefore);
    return { job, at: Math.max(gapEnd('background'), held) };
  }

  /** Sends the next job if it may go now, or sleeps until it may. Does nothing while a request is in flight. */
  function schedule(): void {
    wakeTimer?.abort();
    wakeTimer = null;
    if (closed || flight !== null) return;
    try {
      const now = clock.now();
      const step = nextStep(now);
      if (step === null) return;
      if (step.at <= now) return launch(step.job);
      const timer = new AbortController();
      wakeTimer = timer;
      const onWake = () => {
        if (wakeTimer !== timer) return;
        wakeTimer = null;
        touch(); // a gap, a 429 hold or a budget window just ended
        settleDown();
      };
      clock.sleep(step.at - now, timer.signal).then(onWake, () => {});
    } catch (err) {
      breakdown(err);
    }
  }

  function cancel(job: Job): void {
    if (job.done) return;
    if (flight !== null && flight.job === job) abortFlight(flight, 'cancelled'); // no-op once concluded
    const queue = queues[job.lane];
    if (queue.includes(job)) queue.splice(queue.indexOf(job), 1); // a retry waiting its turn
    fail(job, new IgUnavailableError('cancelled'));
    settleDown();
  }

  function request(spec: IgJob, signal?: AbortSignal): Promise<IgResult> {
    return new Promise<IgResult>((resolve, reject) => {
      if (!LANES.includes(spec.lane) || !KINDS.has(spec.kind) || typeof spec.path !== 'string')
        throw new TypeError('Not an Instagram job: lane, kind or path is wrong.');
      const { lane, kind, path } = spec;
      const onAbort = () => cancel(job);
      const job: Job = { lane, kind, path, signal, resolve, reject, onAbort, retriesUsed: 0, notBefore: -Infinity, done: false };
      let refusal: Error | null = null;
      if (closed || signal?.aborted) refusal = new IgUnavailableError('cancelled');
      else if (pause !== null) refusal = new IgUnavailableError('paused');
      else if (lane === 'interactive') refusal = interactiveRefusal(clock.now());
      if (refusal !== null) return reject(refusal);
      signal?.addEventListener('abort', job.onAbort, { once: true });
      queues[lane].push(job);
      touch();
      settleDown();
    });
  }

  return {
    request,
    noteActivity() {
      if (closed) return;
      lastActivity = clock.now();
      touch();
      notify();
    },
    pause(reason = USER_PAUSE) {
      if (closed) return;
      stop({ kind: 'user', reason, at: clock.now() });
      settleDown();
    },
    hardStop(reason) {
      if (closed) return;
      stop({ kind: 'hard_stop', reason, at: clock.now() });
      if (flight !== null) abortFlight(flight, 'hard_stop', reason);
      settleDown();
    },
    resume() {
      if (closed) return;
      if (pause !== null) {
        // Deleted first: if that fails, the pause stays and the caller hears why.
        db.prepare('DELETE FROM settings WHERE key = ?').run(PAUSE_KEY);
        pause = null;
        touch();
      }
      settleDown();
    },
    wake() {
      if (closed) return;
      if (bridgeDown) touch();
      bridgeDown = false;
      settleDown();
    },
    status() {
      const now = clock.now();
      const used = (lane: Lane, span: number) => countSince(db, lane, now - span);
      const waiting = (lane: Lane) => ({ resetAt: budgetResetAt(lane, now), queued: queues[lane].length });
      const { perDay } = PACING.interactive;
      const { perHour, perDay: backgroundPerDay } = PACING.background;
      return {
        pause: pause === null ? null : { ...pause },
        backoffUntil: backoffUntil !== null && backoffUntil > now ? backoffUntil : null,
        inFlight: flight !== null,
        interactive: { open: isOpen(now), usedToday: used('interactive', DAY), perDay, ...waiting('interactive') },
        background: {
          usedHour: used('background', HOUR),
          perHour,
          usedToday: used('background', DAY),
          perDay: backgroundPerDay,
          ...waiting('background'),
        },
      };
    },
    close() {
      if (closed) return;
      // Closed first, so a transport that calls back while its signal aborts finds nothing left to start.
      closed = true;
      wakeTimer?.abort();
      wakeTimer = null;
      dropQueued('cancelled');
      if (flight !== null) abortFlight(flight, 'cancelled');
      flight = null;
    },
  };
}
