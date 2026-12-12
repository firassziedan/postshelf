import WebSocket from 'ws';
import type { BridgeResponse } from '../../../shared/instagram.ts';
import { BRIDGE_PROTOCOL } from '../../src/bridge/protocol.ts';

/** The origin a Chrome extension with the id `aaaa…a` (32 letters) connects from. */
export const FAKE_EXTENSION_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
export const FAKE_EXTENSION_VERSION = '0.0.0-fake';
export const FAKE_USER_AGENT = 'Mozilla/5.0 (Fake PostShelf Bridge)';

/** Thrown by a `respond` function to answer a job with that bridge error instead of a response. */
export class FakeJobError extends Error {
  readonly kind: 'no_tab' | 'timeout' | 'failed';

  constructor(kind: 'no_tab' | 'timeout' | 'failed') {
    super(`fake ${kind}`);
    this.name = 'FakeJobError';
    this.kind = kind;
  }
}

export type FakeExtensionOptions = {
  port: number;
  token: string;
  /** Defaults to `FAKE_EXTENSION_ORIGIN`. */
  origin?: string;
  /** The Instagram account the fake reports in its hello and with every result; `'111'` by default. */
  igUserId?: string | null;
  /** What the hello says about the Instagram tab; true by default. */
  tabReady?: boolean;
  /** Answers one job. A `FakeJobError` answers with that error; any other failure answers `failed`. */
  respond: (path: string) => BridgeResponse | Promise<BridgeResponse>;
};

export type FakeExtension = {
  /** Every job path the server sent, in order. */
  jobs: string[];
  /** Sends any message as is (tests use it for `status` and malformed messages). */
  send(message: unknown): void;
  /** Resolves with the close code once the socket is closed, whoever closed it. */
  closed: Promise<number>;
  close(): Promise<void>;
};

/** Why the server refused to upgrade: the HTTP status it answered with. */
export type RefusedError = Error & { status?: number };

/**
 * A stand-in for the PostShelf Bridge extension, for tests and the dev mock (Task 22): a `ws` client that offers the bridge
 * protocol and the pairing code, says hello, answers pings and runs each job through `respond`. It resolves once the
 * server welcomed it, and rejects when the server refuses the connection (`status` holds the HTTP status) or closes it
 * before the welcome. It never talks to Instagram.
 */
export function connectFakeExtension(opts: FakeExtensionOptions): Promise<FakeExtension> {
  const igUserId = opts.igUserId === undefined ? '111' : opts.igUserId;
  const jobs: string[] = [];
  let socket: WebSocket;
  try {
    socket = new WebSocket(`ws://127.0.0.1:${opts.port}/api/bridge`, [BRIDGE_PROTOCOL, opts.token], {
      origin: opts.origin ?? FAKE_EXTENSION_ORIGIN,
    });
  } catch (err) {
    return Promise.reject(err); // a code that is not a valid subprotocol token
  }
  const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));

  const send = (message: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(typeof message === 'string' ? message : JSON.stringify(message));
  };
  const answer = async (id: string, path: string) => {
    jobs.push(path);
    try {
      const response = await opts.respond(path);
      send({ type: 'result', id, response, igUserId });
    } catch (err) {
      const error = err instanceof FakeJobError ? err.kind : 'failed';
      send({ type: 'result', id, error, message: 'The fake extension could not run the job.' });
    }
  };
  const fake: FakeExtension = {
    jobs,
    send,
    closed,
    async close() {
      if (socket.readyState !== WebSocket.CLOSED) socket.close(1000);
      await closed;
    },
  };

  return new Promise<FakeExtension>((resolve, reject) => {
    let settled = false;
    const fail = (err: RefusedError) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    socket.on('unexpected-response', (req, res) => {
      res.resume();
      fail(Object.assign(new Error(`The server refused the connection (${res.statusCode}).`), { status: res.statusCode }));
      req.destroy();
    });
    socket.on('error', (err) => fail(err));
    void closed.then((code) => fail(new Error(`The server closed the connection (${code}) before welcoming it.`)));
    socket.on('open', () =>
      send({ type: 'hello', version: FAKE_EXTENSION_VERSION, igUserId, userAgent: FAKE_USER_AGENT, tabReady: opts.tabReady ?? true }),
    );
    socket.on('message', (data) => {
      let message: { type?: unknown; id?: unknown; path?: unknown };
      try {
        message = JSON.parse(String(data)) as typeof message;
      } catch {
        return;
      }
      if (message.type === 'welcome' && !settled) {
        settled = true;
        resolve(fake);
      } else if (message.type === 'ping') send({ type: 'pong' });
      else if (message.type === 'job' && typeof message.id === 'string' && typeof message.path === 'string')
        void answer(message.id, message.path);
    });
  });
}
