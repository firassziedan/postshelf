import type { BridgeResponse } from '../../../shared/instagram.ts';

// The messages between the dashboard server and the PostShelf Bridge extension (Task 21), one JSON object per WebSocket
// text frame. The extension keeps a copy of `BRIDGE_PROTOCOL` and `JOB_PATH_PATTERN`, and a test checks the two match.

/**
 * The WebSocket subprotocol. The extension offers it first and the pairing code second; the server picks this one,
 * so the code is never sent back.
 */
export const BRIDGE_PROTOCOL = 'ig-bridge.v1';

/** The only requests the bridge runs in Chrome: a page of the saved feed, or one post's media info. GET only. */
export const JOB_PATH_PATTERN = /^\/api\/v1\/(?:feed\/saved\/posts\/|media\/\d{1,25}\/info\/)(?:\?[A-Za-z0-9_.%=&+-]*)?$/;

/** How the server closes a socket on purpose: a newer connection replaced it, no hello came, or the code changed. */
export const CLOSE_REPLACED = 4000;
export const CLOSE_NO_HELLO = 4001;
export const CLOSE_UNPAIRED = 4002;

const MAX_PATH_LENGTH = 2048;

/** True for a path (and query) the bridge may run. */
export function isAllowedJobPath(path: string): boolean {
  return typeof path === 'string' && path.length <= MAX_PATH_LENGTH && JOB_PATH_PATTERN.test(path);
}

/** The bridge's own failures: no Instagram tab could be used, the request took too long, or anything else. */
export type BridgeError = 'no_tab' | 'timeout' | 'failed';

export type ExtensionMessage =
  | { type: 'hello'; version: string; igUserId: string | null; userAgent: string; tabReady: boolean }
  | { type: 'result'; id: string; response: BridgeResponse; igUserId: string | null }
  | { type: 'result'; id: string; error: BridgeError; message: string }
  | { type: 'status'; igUserId: string | null; tabReady: boolean }
  | { type: 'ping' }
  | { type: 'pong' };

export type ServerMessage = { type: 'welcome' } | { type: 'job'; id: string; path: string } | { type: 'ping' } | { type: 'pong' };

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text =
  (max: number, min = 0): Check =>
  (value) =>
    typeof value === 'string' && value.length >= min && value.length <= max;
const oneOf =
  (...values: unknown[]): Check =>
  (value) =>
    values.includes(value);
const isBoolean: Check = (value) => typeof value === 'boolean';
const isStatus: Check = (value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 999;
const isId = text(64, 1);
const isUserId: Check = (value) => value === null || text(64, 1)(value);

/** An object with exactly these keys, each passing its check. */
const shape =
  (fields: Record<string, Check>): Check =>
  (value) => {
    if (!isObject(value)) return false;
    const keys = Object.keys(value);
    return keys.length === Object.keys(fields).length && keys.every((key) => Object.hasOwn(fields, key) && fields[key](value[key]));
  };

const RESPONSE = shape({
  status: isStatus,
  finalUrl: text(8192),
  redirected: isBoolean,
  contentType: text(512),
  body: text(Infinity),
});

const MESSAGES: readonly Check[] = [
  shape({ type: oneOf('hello'), version: text(64, 1), igUserId: isUserId, userAgent: text(1024), tabReady: isBoolean }),
  shape({ type: oneOf('result'), id: isId, response: RESPONSE, igUserId: isUserId }),
  shape({ type: oneOf('result'), id: isId, error: oneOf('no_tab', 'timeout', 'failed'), message: text(2000) }),
  shape({ type: oneOf('status'), igUserId: isUserId, tabReady: isBoolean }),
  shape({ type: oneOf('ping') }),
  shape({ type: oneOf('pong') }),
];

/** Reads one message from the extension. Anything that is not exactly one of the messages above reads as null. */
export function parseExtensionMessage(raw: string): ExtensionMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return MESSAGES.some((check) => check(value)) ? (value as ExtensionMessage) : null;
}

/** The job id of something that claims to be a result, readable or not; null when it does not even say that much. */
export function resultIdOf(raw: string): string | null {
  try {
    const value: unknown = JSON.parse(raw);
    return isObject(value) && value.type === 'result' && isId(value.id) ? (value.id as string) : null;
  } catch {
    return null;
  }
}
