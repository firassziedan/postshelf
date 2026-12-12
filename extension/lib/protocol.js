// The messages between PostShelf Bridge and the dashboard server, one JSON object per WebSocket text frame. The server's
// side is `server/src/bridge/protocol.ts`: `BRIDGE_PROTOCOL`, `JOB_PATH_PATTERN` and the close codes here are copies of
// it, and a server test (`bridgeParity.test.ts`) checks that they still match.

/** The WebSocket subprotocol. PostShelf Bridge offers it first and the pairing code second; the server picks this one. */
export const BRIDGE_PROTOCOL = 'ig-bridge.v1';

/** The only requests PostShelf Bridge runs: a page of the saved feed, or one post's media info. GET only. */
export const JOB_PATH_PATTERN = /^\/api\/v1\/(?:feed\/saved\/posts\/|media\/\d{1,25}\/info\/)(?:\?[A-Za-z0-9_.%=&+-]*)?$/;

/** How the server closes the socket on purpose: a newer connection replaced it, no hello came, or the code changed. */
export const CLOSE_REPLACED = 4000;
export const CLOSE_NO_HELLO = 4001;
export const CLOSE_UNPAIRED = 4002;

const MAX_PATH_LENGTH = 2048;
const MAX_ID_LENGTH = 64;

/**
 * True for a path (and query) PostShelf Bridge may run.
 * @param {unknown} path
 * @returns {boolean}
 */
export function isAllowedJobPath(path) {
  return typeof path === 'string' && path.length <= MAX_PATH_LENGTH && JOB_PATH_PATTERN.test(path);
}

/**
 * @typedef {{ type: 'welcome' } | { type: 'job', id: string, path: string } | { type: 'ping' } | { type: 'pong' }} ServerMessage
 */

/**
 * Reads one text frame from the server. Anything that is not exactly a welcome, a job, a ping or a pong reads as null.
 * A job is read whatever its path, so that a path off the allow-list can still be answered with a refusal.
 * @param {unknown} text
 * @returns {ServerMessage | null}
 */
export function parseServerMessage(text) {
  if (typeof text !== 'string') return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).length;
  switch (value.type) {
    case 'welcome':
    case 'ping':
    case 'pong':
      return keys === 1 ? { type: value.type } : null;
    case 'job': {
      const { id, path } = value;
      const readable = typeof id === 'string' && id.length >= 1 && id.length <= MAX_ID_LENGTH && typeof path === 'string';
      return keys === 3 && readable ? { type: 'job', id, path } : null;
    }
    default:
      return null;
  }
}

/** The server's limits on what a result carries (longer text makes the whole message unreadable to it). */
export const MAX_USER_ID_LENGTH = 64;
const MAX_URL_LENGTH = 8192;
const MAX_TYPE_LENGTH = 512;
const MAX_MESSAGE_LENGTH = 2000;
const BRIDGE_ERRORS = ['no_tab', 'timeout', 'failed'];

/**
 * An Instagram account id as the server reads it: 1 to 64 characters, or null (logged out). Never an empty string.
 * @param {unknown} value
 * @returns {string | null}
 */
export function accountOf(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_USER_ID_LENGTH ? value : null;
}

/**
 * @typedef {{ status: number, finalUrl: string, redirected: boolean, contentType: string, body: string }} BridgeResponse
 * @typedef {{ response: BridgeResponse, igUserId: string | null }} JobAnswer
 * @typedef {{ error: 'no_tab' | 'timeout' | 'failed', message: string }} JobFailure
 */

/**
 * What `igFetch` answered, rebuilt with exactly the five response fields and the account, or null when it is not
 * such an answer. Any other field (a header, say) is left behind.
 * @param {unknown} value
 * @returns {JobAnswer | null}
 */
export function readAnswer(value) {
  if (typeof value !== 'object' || value === null) return null;
  const { response } = value;
  if (typeof response !== 'object' || response === null) return null;
  const { status, finalUrl, redirected, contentType, body } = response;
  if (!Number.isInteger(status) || status < 0 || status > 999) return null;
  if (typeof finalUrl !== 'string' || typeof redirected !== 'boolean') return null;
  if (typeof contentType !== 'string' || typeof body !== 'string') return null;
  return {
    response: {
      status,
      finalUrl: finalUrl.slice(0, MAX_URL_LENGTH),
      redirected,
      contentType: contentType.slice(0, MAX_TYPE_LENGTH),
      body,
    },
    igUserId: accountOf(value.igUserId),
  };
}

/**
 * The `result` message for a job, built field by field so that it holds exactly what the server reads: the answer,
 * or else a bridge failure with its message.
 * @param {string} id
 * @param {JobAnswer | JobFailure | unknown} outcome
 */
export function resultMessage(id, outcome) {
  const answer = readAnswer(outcome);
  if (answer !== null) return { type: 'result', id, response: answer.response, igUserId: answer.igUserId };
  const error = BRIDGE_ERRORS.includes(outcome?.error) ? outcome.error : 'failed';
  const message =
    typeof outcome?.message === 'string' && outcome.message !== ''
      ? outcome.message.slice(0, MAX_MESSAGE_LENGTH)
      : 'PostShelf Bridge could not run the request.';
  return { type: 'result', id, error, message };
}
