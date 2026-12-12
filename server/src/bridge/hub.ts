import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import type { BridgeResponse, BridgeState } from '../../../shared/instagram.ts';
import { systemClock } from '../instagram/clock.ts';
import type { Clock } from '../instagram/clock.ts';
import { BridgeUnavailableError, IgHardStopError } from '../instagram/errors.ts';
import { PACING } from '../instagram/limits.ts';
import { bindAccount, getBoundAccount, getPairedOrigin } from './pairing.ts';
import { CLOSE_NO_HELLO, CLOSE_REPLACED, CLOSE_UNPAIRED, isAllowedJobPath, parseExtensionMessage, resultIdOf } from './protocol.ts';
import type { ExtensionMessage, ServerMessage } from './protocol.ts';

export const HELLO_TIMEOUT_MS = 5000;
export const PING_INTERVAL_MS = 20_000;
export const SILENCE_LIMIT_MS = 60_000;
/** A backstop for a job nobody gave up on: the pacer's own timeout (30 s) normally ends it first. */
export const DEFAULT_JOB_TIMEOUT_MS = PACING.requestTimeoutMs + 15_000;

/** The banner's words when an answer comes from another account than the library's, or from a logged-out Chrome. */
export const OTHER_ACCOUNT = 'Chrome is logged into a different Instagram account than the one this library is linked to.';
export const LOGGED_OUT = 'Instagram is logged out in Chrome. Log in again, then press Resume.';

const OPEN = 1; // WebSocket.OPEN

/** The parts of a `ws` WebSocket the hub uses. */
export type BridgeSocket = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
};

/** What the hub needs from the pacer: stop every lane, and let jobs held for the bridge go on. */
export type PacerControls = { hardStop(reason: string): void; wake(): void };

export type BridgeHub = {
  /** Takes over a socket whose pairing was checked before the upgrade; it replaces any older one. */
  attach(socket: BridgeSocket, origin: string): void;
  /** Runs one job in Chrome (the pacer's transport). */
  transport(path: string, signal?: AbortSignal): Promise<BridgeResponse>;
  state(): BridgeState;
  /** Closes the current socket because its pairing code is no longer valid. */
  disconnect(): void;
  close(): void;
};

type HubDeps = {
  db: Database;
  pacerControls: PacerControls;
  clock?: Clock;
  jobTimeoutMs?: number;
  onChange?: () => void;
};

type Hello = Extract<ExtensionMessage, { type: 'hello' }>;
type Result = Extract<ExtensionMessage, { type: 'result' }>;
type Settled = { response: BridgeResponse } | { error: unknown };
type Job = { settle(outcome: Settled): void };

/** One extension connection. `jobs` are the jobs sent on it that have no answer yet. */
type Conn = {
  socket: BridgeSocket;
  hello: Hello | null;
  tabReady: boolean;
  igUserId: string | null;
  lastHeard: number;
  nextPing: number;
  timers: AbortController;
  jobs: Map<string, Job>;
  released: boolean;
};

const ignore = () => {};

/**
 * The server's end of the PostShelf Bridge: one extension at a time, over a WebSocket whose pairing code and origin were
 * checked before the upgrade. The extension must say hello within `HELLO_TIMEOUT_MS`; the server pings it every
 * `PING_INTERVAL_MS` and drops it after `SILENCE_LIMIT_MS` without a message. Jobs go only to a connection that said
 * hello. Every answer's Instagram account is checked before its data is handed on (P4): the first account binds the
 * library, and another account or none stops every lane through `pacerControls.hardStop`, dropping the data.
 */
export function createBridgeHub(deps: HubDeps): BridgeHub {
  const { db, pacerControls } = deps;
  const clock = deps.clock ?? systemClock;
  const jobTimeoutMs = deps.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  let current: Conn | null = null;
  let awaitingTab = false; // a job failed with no_tab: the next report of a ready tab wakes the pacer
  let closed = false;

  const changed = () => {
    if (closed) return;
    try {
      deps.onChange?.();
    } catch (err) {
      console.error('PostShelf Bridge: a status listener failed:', err);
    }
  };

  const send = (conn: Conn, message: ServerMessage) => {
    if (conn.socket.readyState === OPEN) conn.socket.send(JSON.stringify(message));
  };

  const finish = (conn: Conn, id: string, outcome: Settled) => {
    const job = conn.jobs.get(id);
    if (job === undefined) return; // answered, given up or never sent on this connection: ignored
    conn.jobs.delete(id);
    job.settle(outcome);
  };

  /**
   * The connection is over (closed, replaced, silent, or the hub closed): its timers stop and each job it was given
   * fails as "maybe sent", since it may have reached Instagram (P35).
   */
  function release(conn: Conn): void {
    if (conn.released) return;
    conn.released = true;
    conn.timers.abort();
    for (const id of [...conn.jobs.keys()])
      finish(conn, id, { error: new BridgeUnavailableError('timeout', 'PostShelf Bridge disconnected during the request.') });
    if (current === conn) {
      current = null;
      changed();
    }
  }

  /** Pings on time, and drops the connection once it has been silent for the limit. */
  function watch(conn: Conn): void {
    if (conn.released) return;
    const now = clock.now();
    if (now - conn.lastHeard >= SILENCE_LIMIT_MS) {
      conn.socket.terminate();
      return release(conn);
    }
    if (now >= conn.nextPing) {
      send(conn, { type: 'ping' });
      conn.nextPing = now + PING_INTERVAL_MS;
    }
    const wait = Math.min(conn.nextPing, conn.lastHeard + SILENCE_LIMIT_MS) - now;
    clock.sleep(wait, conn.timers.signal).then(() => watch(conn), ignore);
  }

  /** The answer's account, checked against the library's: the words of the hard stop, or null when it may be used. */
  function accountRefusal(igUserId: string | null): string | null {
    if (igUserId === null) return LOGGED_OUT;
    const bound = getBoundAccount(db);
    if (bound === null) {
      bindAccount(db, igUserId);
      return null;
    }
    return bound === igUserId ? null : OTHER_ACCOUNT;
  }

  function onResult(conn: Conn, msg: Result): void {
    if (!conn.jobs.has(msg.id)) return;
    if ('error' in msg) {
      if (msg.error === 'no_tab') {
        conn.tabReady = false;
        awaitingTab = true;
        changed();
      }
      const error =
        msg.error === 'failed'
          ? new Error('PostShelf Bridge could not run the request.')
          : new BridgeUnavailableError(msg.error); // no_tab: not sent; timeout: maybe sent (P30)
      return finish(conn, msg.id, { error });
    }
    conn.igUserId = msg.igUserId;
    conn.tabReady = true;
    let refusal: string | null;
    try {
      refusal = accountRefusal(msg.igUserId);
    } catch (err) {
      console.error('PostShelf Bridge: could not check the Instagram account of an answer:', err);
      finish(conn, msg.id, { error: new Error('The Instagram account of the answer could not be checked.') });
      return changed();
    }
    if (refusal !== null) {
      // Every lane stops first, so the pacer rejects the job as a hard stop; the data is never handed on.
      pacerControls.hardStop(refusal);
      finish(conn, msg.id, { error: new IgHardStopError(refusal) });
    } else finish(conn, msg.id, { response: msg.response });
    changed();
  }

  function onMessage(conn: Conn, data: unknown, isBinary: boolean): void {
    if (conn.released) return;
    conn.lastHeard = clock.now();
    const raw = !isBinary && Buffer.isBuffer(data) ? data.toString('utf8') : null;
    const msg = raw === null ? null : parseExtensionMessage(raw);
    if (msg === null) {
      // An answer that cannot be read may still have been sent to Instagram: its job fails as "maybe sent".
      const id = raw === null ? null : resultIdOf(raw);
      if (id !== null) finish(conn, id, { error: new Error('PostShelf Bridge sent an answer the app could not read.') });
      return;
    }
    if (msg.type === 'ping') return send(conn, { type: 'pong' });
    if (msg.type === 'pong') return;
    if (msg.type === 'hello') {
      conn.hello = msg;
      conn.tabReady = msg.tabReady;
      conn.igUserId = msg.igUserId;
      awaitingTab = false;
      send(conn, { type: 'welcome' });
      changed();
      return pacerControls.wake(); // the extension is here: jobs held for it go on
    }
    if (conn.hello === null) return; // nothing else counts before the hello
    if (msg.type === 'result') return onResult(conn, msg);
    conn.tabReady = msg.tabReady;
    conn.igUserId = msg.igUserId;
    changed();
    if (msg.tabReady && awaitingTab) {
      awaitingTab = false;
      pacerControls.wake();
    }
  }

  function attach(socket: BridgeSocket, origin: string): void {
    // The guard checked the pairing before the upgrade; this only makes sure no other route hands over a socket.
    if (closed || origin !== getPairedOrigin(db)) return socket.terminate();
    const now = clock.now();
    const conn: Conn = {
      socket,
      hello: null,
      tabReady: false,
      igUserId: null,
      lastHeard: now,
      nextPing: now + PING_INTERVAL_MS,
      timers: new AbortController(),
      jobs: new Map(),
      released: false,
    };
    socket.on('message', (data, isBinary) => {
      try {
        onMessage(conn, data, isBinary);
      } catch (err) {
        console.error('PostShelf Bridge: could not handle a message from the extension:', err);
      }
    });
    socket.on('close', () => release(conn));
    // Only a socket the hub could listen to replaces the current one.
    const previous = current;
    current = conn;
    if (previous !== null) {
      previous.socket.close(CLOSE_REPLACED, 'Replaced by a newer connection');
      release(previous);
    }
    const noHello = () => {
      if (conn.hello !== null || conn.released) return;
      socket.close(CLOSE_NO_HELLO, 'No hello');
      release(conn);
    };
    clock.sleep(HELLO_TIMEOUT_MS, conn.timers.signal).then(noHello, ignore);
    watch(conn);
    changed();
  }

  function transport(path: string, signal?: AbortSignal): Promise<BridgeResponse> {
    return new Promise<BridgeResponse>((resolve, reject) => {
      if (!isAllowedJobPath(path)) return reject(new Error('PostShelf Bridge only runs saved-feed and post-info requests.'));
      if (signal?.aborted) return reject(signal.reason);
      const conn = current;
      if (closed || conn === null || conn.hello === null || conn.socket.readyState !== OPEN)
        return reject(new BridgeUnavailableError('not_connected'));
      const id = randomUUID();
      const timer = new AbortController();
      const onAbort = () => finish(conn, id, { error: signal?.reason });
      conn.jobs.set(id, {
        settle(outcome) {
          timer.abort();
          signal?.removeEventListener('abort', onAbort);
          if ('response' in outcome) resolve(outcome.response);
          else reject(outcome.error);
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      const onTimeout = () => finish(conn, id, { error: new BridgeUnavailableError('timeout') });
      clock.sleep(jobTimeoutMs, timer.signal).then(onTimeout, ignore);
      try {
        send(conn, { type: 'job', id, path });
      } catch {
        finish(conn, id, { error: new BridgeUnavailableError('timeout') }); // it may have left in part
      }
    });
  }

  return {
    attach,
    transport,
    state() {
      const conn = current?.hello ? current : null;
      return {
        paired: getPairedOrigin(db) !== null,
        connected: conn !== null,
        tabReady: conn?.tabReady ?? false,
        extensionVersion: conn?.hello?.version ?? null,
        igUserId: conn?.igUserId ?? null,
        boundAccount: getBoundAccount(db),
        userAgent: conn?.hello?.userAgent ?? null,
      };
    },
    disconnect() {
      const conn = current;
      if (conn !== null) {
        conn.socket.close(CLOSE_UNPAIRED, 'The pairing code changed');
        release(conn);
      }
      changed();
    },
    close() {
      if (closed) return;
      closed = true;
      const conn = current;
      if (conn !== null) {
        conn.socket.terminate();
        release(conn);
      }
    },
  };
}
