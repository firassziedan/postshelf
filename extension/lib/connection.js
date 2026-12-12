import {
  accountOf,
  BRIDGE_PROTOCOL,
  CLOSE_NO_HELLO,
  CLOSE_REPLACED,
  CLOSE_UNPAIRED,
  isAllowedJobPath,
  parseServerMessage,
  resultMessage,
} from './protocol.js';

// PostShelf Bridge's end of the bridge: one WebSocket to the dashboard on 127.0.0.1, opened with the pairing code. It says
// hello, answers each job with one result and keeps the connection alive with pings. It never decides on its own to
// run anything: every request to Instagram is a job the dashboard sent.

export const DEFAULT_PORT = 4317;
export const PING_INTERVAL_MS = 20_000;
/** Three ping intervals (60 s) without a word from the dashboard: the connection is dead even if no close came. */
const SILENT_TICKS = 3;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;
const MAX_SEEN_JOBS = 1000;
const OPEN = 1; // WebSocket.OPEN

const REFUSED = 'PostShelf Bridge only runs saved-feed and post-info requests.';
const COULD_NOT_RUN = 'PostShelf Bridge could not run the request.';

/**
 * Where a park is kept: `{ parkedCode, reason }`. The dashboard closed with 4002 or 4000, and PostShelf Bridge waits for the
 * user while the stored code is still `parkedCode`. It lives in session storage so that it outlives the service
 * worker, which Chrome stops once idle and the alarm starts again a minute later.
 */
export const PARK_KEY = 'bridgePark';
const PARK_WORDS = {
  code_changed: "The pairing code changed. Paste the new code from the dashboard's Settings.",
  replaced: 'Another copy of PostShelf Bridge took over the connection (in another Chrome profile?). Press Pair to take it back.',
};

/** An in-memory stand-in for `chrome.storage.session`, for callers that pass none. */
function memoryArea() {
  const values = new Map();
  return {
    get: async (key) => (values.has(key) ? { [key]: values.get(key) } : {}),
    set: async (items) => {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
}

/** @param {unknown} value */
export const isPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;

/**
 * @typedef {{ status: 'not_paired' | 'connecting' | 'connected' | 'error', lastError: string | null, tabReady: boolean }} ConnectionState
 * @typedef {{ tabReady: boolean, igUserId: string | null }} TabLook
 */

/**
 * @param {{
 *   WebSocketImpl: typeof WebSocket,
 *   storage: { get(keys: string[]): Promise<{ port?: number, code?: string }> },
 *   session?: { get(key: string): Promise<object>, set(items: object): Promise<void>, remove(key: string): Promise<void> },
 *   runner: { run(path: string): Promise<unknown>, peek(): Promise<TabLook> },
 *   setTimer: (fn: () => void, ms: number) => unknown,
 *   clearTimer: (id: unknown) => void,
 *   version: string,
 *   userAgent: string,
 * }} deps
 */
export function createConnection(deps) {
  const { WebSocketImpl, storage, session = memoryArea(), runner, setTimer, clearTimer, version, userAgent } = deps;
  /** @type {ConnectionState['status']} */
  let status = 'not_paired';
  let lastError = null;
  let tabReady = false;
  let port = DEFAULT_PORT;

  let socket = null; // the socket of the current connection or attempt
  let attempt = 0; // bumped by every dial and stop: the async steps of an older one give up
  let dialing = false; // reading the code and looking at the tab, before a socket exists
  let parked = false; // the dashboard said not to come back on our own (replaced, or the code changed)
  let parkCleared = Promise.resolve(); // a stop's removal of the stored park, which the next dial waits for
  let dialedCode = null; // the code the current socket was opened with
  let retryTimer = null;
  let retryMs = FIRST_RETRY_MS;
  let pingTimer = null;
  let welcomed = false;
  let heard = false;
  let silentTicks = 0;
  let reported = null; // the tab and account as the dashboard last heard them
  let seenJobs = new Set();
  let refreshing = null;

  const set = (next, error) => {
    status = next;
    lastError = error;
  };

  /** Sends on `target` if it is still the current, open socket. */
  const send = (target, message) => {
    if (target === socket && target.readyState === OPEN) target.send(JSON.stringify(message));
  };

  /** Looks at the Instagram tab; a failed look reads as no tab. */
  async function look() {
    try {
      const seen = await runner.peek();
      return { tabReady: seen?.tabReady === true, igUserId: accountOf(seen?.igUserId) };
    } catch {
      return { tabReady: false, igUserId: null };
    }
  }

  /** Forgets `target` as the current socket and stops its pings. */
  function release(target) {
    if (target !== socket) return;
    socket = null;
    welcomed = false;
    seenJobs = new Set();
    if (pingTimer !== null) clearTimer(pingTimer);
    pingTimer = null;
  }

  function scheduleRetry() {
    const delay = retryMs;
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    retryTimer = setTimer(() => {
      retryTimer = null;
      void dial();
    }, delay);
  }

  /** Gives up on a socket that went quiet, and dials again after the backoff. */
  function drop(target, message) {
    release(target);
    try {
      target.close(1000, 'No answer from the dashboard');
    } catch {
      // already closing
    }
    set('error', message);
    scheduleRetry();
  }

  /** The stored park, or null; one that cannot be read counts as none. */
  async function readPark() {
    try {
      const park = (await session.get(PARK_KEY))?.[PARK_KEY];
      return typeof park?.parkedCode === 'string' && Object.hasOwn(PARK_WORDS, park.reason) ? park : null;
    } catch {
      return null;
    }
  }

  async function clearPark() {
    try {
      await session.remove(PARK_KEY);
    } catch {
      // nothing stored, or storage is gone: either way there is no park left to honour
    }
  }

  /** Waits for the user: in this worker, and (stored) in the next one while the code stays `code`. */
  function park(code, reason) {
    parked = true;
    set('error', PARK_WORDS[reason]);
    (async () => session.set({ [PARK_KEY]: { parkedCode: code, reason } }))().catch(() => {});
  }

  async function dial() {
    const mine = ++attempt;
    dialing = true;
    set('connecting', null);
    try {
      const stored = (await storage.get(['port', 'code'])) ?? {};
      if (mine !== attempt) return;
      port = stored.port ?? DEFAULT_PORT;
      if (typeof stored.code !== 'string' || stored.code === '') return set('not_paired', null);
      await parkCleared;
      const parkedBefore = await readPark();
      if (mine !== attempt) return;
      if (parkedBefore !== null && parkedBefore.parkedCode === stored.code) {
        parked = true;
        return set('error', PARK_WORDS[parkedBefore.reason]);
      }
      if (parkedBefore !== null) await clearPark(); // a new code: the wait is over
      if (!isPort(port)) {
        parked = true;
        return set('error', 'The saved port is not valid. Pair again.');
      }
      const seen = await look(); // before the socket opens: the hello has to go out within 5 s
      if (mine !== attempt) return;
      let next;
      try {
        next = new WebSocketImpl(`ws://127.0.0.1:${port}/api/bridge`, [BRIDGE_PROTOCOL, stored.code]);
      } catch {
        parked = true;
        return set('error', "That code can't be used. Copy it again from the dashboard's Settings, then press Pair.");
      }
      socket = next;
      dialedCode = stored.code;
      next.addEventListener('open', () => onOpen(next, seen));
      next.addEventListener('message', (event) => onMessage(next, event));
      next.addEventListener('close', (event) => onClose(next, event));
      next.addEventListener('error', () => {}); // a close always follows, and says more
    } catch {
      if (mine !== attempt) return;
      set('error', 'PostShelf Bridge could not read its settings. Trying again…');
      scheduleRetry();
    } finally {
      if (mine === attempt) dialing = false;
    }
  }

  function onOpen(target, seen) {
    if (target !== socket) return;
    tabReady = seen.tabReady;
    reported = seen;
    send(target, {
      type: 'hello',
      version: String(version).slice(0, 64),
      igUserId: seen.igUserId,
      userAgent: String(userAgent).slice(0, 1024),
      tabReady: seen.tabReady,
    });
  }

  function onMessage(target, event) {
    if (target !== socket) return;
    heard = true; // any frame says the dashboard is there
    const message = parseServerMessage(event?.data); // text frames only: anything else reads as null
    if (message === null) return;
    if (message.type === 'welcome') return onWelcome(target);
    if (message.type === 'ping') {
      send(target, { type: 'pong' });
      void refresh();
      return;
    }
    if (message.type === 'job') void onJob(target, message);
  }

  function onWelcome(target) {
    if (welcomed) return;
    welcomed = true;
    retryMs = FIRST_RETRY_MS;
    silentTicks = 0;
    set('connected', null);
    schedulePing(target);
  }

  function schedulePing(target) {
    pingTimer = setTimer(() => {
      pingTimer = null;
      if (target !== socket) return;
      silentTicks = heard ? 0 : silentTicks + 1;
      heard = false;
      if (silentTicks >= SILENT_TICKS) return drop(target, 'The dashboard stopped answering. Trying again…');
      send(target, { type: 'ping' });
      schedulePing(target);
    }, PING_INTERVAL_MS);
  }

  /** Answers one job with exactly one result. The path is checked here first; the runner checks it again. */
  async function onJob(target, { id, path }) {
    if (seenJobs.has(id)) return; // never run the same job twice
    seenJobs.add(id);
    if (seenJobs.size > MAX_SEEN_JOBS) seenJobs.delete(seenJobs.values().next().value);
    if (!isAllowedJobPath(path)) return send(target, resultMessage(id, { error: 'failed', message: REFUSED }));
    let outcome;
    try {
      outcome = await runner.run(path);
    } catch {
      outcome = { error: 'failed', message: COULD_NOT_RUN };
    }
    const result = resultMessage(id, outcome);
    // The dashboard reads the tab and the account off each result, so they count as reported.
    if ('response' in result) {
      tabReady = true;
      reported = { tabReady: true, igUserId: result.igUserId };
    } else if (result.error === 'no_tab') {
      tabReady = false;
      if (reported !== null) reported = { ...reported, tabReady: false };
    }
    send(target, result);
  }

  function onClose(target, event) {
    if (target !== socket) return;
    const wasWelcomed = welcomed;
    release(target);
    const code = event?.code;
    if (code === CLOSE_UNPAIRED) return park(dialedCode, 'code_changed');
    if (code === CLOSE_REPLACED) return park(dialedCode, 'replaced');
    let message;
    if (code === CLOSE_NO_HELLO) message = 'The dashboard closed the connection. Trying again…';
    else if (wasWelcomed) message = 'Lost the connection to the dashboard. Trying again…';
    else message = `Can't connect to the dashboard on port ${port}. Trying again… Press Pair to check the port and code.`;
    set('error', message);
    scheduleRetry();
  }

  /** Looks at the tab again, and tells the dashboard when the tab or the account changed since it last heard. */
  async function lookAndReport() {
    const seen = await look();
    tabReady = seen.tabReady;
    const target = socket;
    if (target === null || !welcomed) return;
    if (reported !== null && reported.tabReady === seen.tabReady && reported.igUserId === seen.igUserId) return;
    reported = seen;
    send(target, { type: 'status', igUserId: seen.igUserId, tabReady: seen.tabReady });
  }

  function refresh() {
    if (refreshing === null)
      refreshing = lookAndReport().finally(() => {
        refreshing = null;
      });
    return refreshing;
  }

  return {
    /** Connects unless a connection, an attempt or a retry is already under way, or the dashboard said to wait. */
    start() {
      if (dialing || socket !== null || retryTimer !== null || parked) return;
      void dial();
    },
    /**
     * Closes the connection and cancels every timer; the next start begins afresh (the backoff too). It is the user's
     * restart (a new code, Pair, Forget), so it also ends a park, stored or not.
     */
    stop() {
      attempt += 1;
      dialing = false;
      parked = false;
      parkCleared = clearPark();
      if (retryTimer !== null) clearTimer(retryTimer);
      retryTimer = null;
      retryMs = FIRST_RETRY_MS;
      const target = socket;
      if (target !== null) {
        release(target);
        try {
          target.close(1000, 'PostShelf Bridge stopped');
        } catch {
          // already closing
        }
      }
      set('error', null);
    },
    refresh,
    /** @returns {ConnectionState} */
    state: () => ({ status, lastError, tabReady }),
  };
}

/** What the popup adds under a refused code: a new extension id is refused until the dashboard makes a new code. */
export const PAIRING_HINT =
  "If PostShelf Bridge worked before and you have loaded it from another folder since, press New code in the dashboard's Settings and paste that one.";

/**
 * The popup's Pair check: asks the dashboard on `port` whether `code` is its pairing code. A plain GET with the code
 * in `x-bridge-token`: Chrome lets an extension with host permission for 127.0.0.1 send it without a CORS preflight
 * (a preflight would carry no code and be refused).
 * @returns {Promise<'ok' | 'bad_code' | 'not_running' | 'not_dashboard'>}
 */
export async function checkPairing({ fetchImpl, port, code, timeoutMs = 5000 }) {
  let res;
  try {
    res = await fetchImpl(`http://127.0.0.1:${port}/api/bridge/check`, {
      headers: { 'x-bridge-token': code },
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return 'not_running';
  }
  if (res.status === 403) return 'bad_code';
  if (res.status !== 200) return 'not_dashboard';
  try {
    const body = await res.json();
    return body?.ok === true && body.app === 'postshelf' ? 'ok' : 'not_dashboard';
  } catch {
    return 'not_dashboard';
  }
}

/** The popup's words for a Pair check's outcome. */
export function pairingMessage(outcome, port) {
  switch (outcome) {
    case 'ok':
      return 'Paired';
    case 'bad_code':
      return "That code isn't right — copy it again from the dashboard's Settings.";
    case 'not_running':
      return `The dashboard isn't running on port ${port}.`;
    default:
      return `Something else is answering on port ${port}. Check the port in the dashboard's Settings.`;
  }
}

/**
 * The popup's status line for a connection state, and a second line with more detail.
 * @param {ConnectionState} state
 */
export function statusLine({ status, lastError, tabReady }) {
  if (status === 'connected')
    return tabReady
      ? { text: 'Connected · Instagram tab ready', detail: '' }
      : { text: 'Connected · No Instagram tab open', detail: 'PostShelf Bridge opens one, pinned, when the dashboard needs it.' };
  if (status === 'connecting') return { text: 'Connecting…', detail: '' };
  if (status === 'not_paired')
    return { text: 'Not connected', detail: "Not paired yet. Paste the code from the dashboard's Settings, then press Pair." };
  return { text: 'Not connected', detail: lastError ?? '' };
}
