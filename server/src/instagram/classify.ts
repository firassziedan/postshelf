import type { BridgeResponse } from '../../../shared/instagram.ts';

/**
 * What an Instagram answer means for the pacer. `ok` carries the parsed JSON. `unavailable` is the post itself being gone
 * or hidden. `rate_limited` is a 429. `transient` is worth trying again later. `hard_stop` ends all requests until the user
 * resumes. A `reason` is a raw token or Instagram's own message, and `hardStopReason` turns a hard stop's into words.
 */
export type IgOutcome =
  | { type: 'ok'; data: unknown }
  | { type: 'unavailable'; reason: string }
  | { type: 'rate_limited' }
  | { type: 'hard_stop'; reason: string }
  | { type: 'transient'; reason: string };

// Instagram names these in `message` or `error_type` when it wants the account looked at, and the sync must not push on.
const HARD_STOP_TOKENS: ReadonlySet<string> = new Set([
  'checkpoint_required',
  'challenge_required',
  'feedback_required',
  'login_required',
]);
const UNAVAILABLE_RE = /not found|unavailable|deleted|not authori[sz]ed|private/i;

/** Where a redirect to the login page, a challenge or the home page left the request, if it did. */
function redirectReason(finalUrl: string): string | null {
  let path: string;
  try {
    path = new URL(finalUrl).pathname;
  } catch {
    return null;
  }
  if (path === '/') return 'home_redirect';
  if (/^\/accounts\/login(\/|$)/.test(path)) return 'login_redirect';
  if (/^\/challenge(\/|$)/.test(path)) return 'challenge_redirect';
  return null;
}

/**
 * The first matching rule decides, so the order matters: a failed fetch, then a redirect to login/challenge/home (a hard
 * stop, even on a 429), then a hard-stop token in the JSON (a hard stop, even on a 429), then a 429 (rate limited, whatever
 * the body), then HTML or unreadable bodies, 401/403, gone or hidden, 5xx, and finally 2xx. Anything unknown is a stop.
 */
export function classifyResponse(r: BridgeResponse): IgOutcome {
  if (r.status === 0) return { type: 'transient', reason: 'fetch_failed' };
  const redirected = redirectReason(r.finalUrl);
  if (redirected !== null) return { type: 'hard_stop', reason: redirected };

  let json: unknown;
  try {
    json = JSON.parse(r.body);
  } catch {
    if (r.status === 429) return { type: 'rate_limited' };
    const html = r.body.trimStart().startsWith('<') || /html/i.test(r.contentType);
    return html ? { type: 'hard_stop', reason: 'html_response' } : { type: 'transient', reason: 'unreadable_response' };
  }
  const isObject = typeof json === 'object' && json !== null && !Array.isArray(json);
  const fields = isObject ? (json as Record<string, unknown>) : {};
  const message = typeof fields.message === 'string' && fields.message !== '' ? fields.message : null;
  const errorType = typeof fields.error_type === 'string' ? fields.error_type : null;
  const httpReason = `http_${r.status}`;

  for (const token of [message, errorType])
    if (token !== null && HARD_STOP_TOKENS.has(token)) return { type: 'hard_stop', reason: token };
  if (r.status === 429) return { type: 'rate_limited' };
  if (r.status === 401 || r.status === 403) return { type: 'hard_stop', reason: message ?? httpReason };
  if (r.status === 404 || (r.status === 400 && message !== null && UNAVAILABLE_RE.test(message)))
    return { type: 'unavailable', reason: message ?? httpReason };
  if (r.status >= 500) return { type: 'transient', reason: httpReason };
  if (r.status >= 200 && r.status < 300)
    return fields.status === 'fail' ? { type: 'transient', reason: message ?? 'status_fail' } : { type: 'ok', data: json };
  // Any other 4xx, and a 1xx or 3xx that fetch did not resolve, is a refusal nobody has described yet.
  return { type: 'hard_stop', reason: httpReason };
}

const VERIFY = "Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume.";
const LOGGED_OUT = 'Instagram logged you out in Chrome. Log in again, then press Resume.';
const HARD_STOP_WORDS: ReadonlyMap<string, string> = new Map([
  ['challenge_required', VERIFY],
  ['checkpoint_required', VERIFY],
  ['challenge_redirect', VERIFY],
  ['login_required', LOGGED_OUT],
  ['login_redirect', LOGGED_OUT],
  ['feedback_required', 'Instagram blocked an action and asked to slow down. Wait a while, then press Resume.'],
  [
    'home_redirect',
    'Instagram sent Chrome back to its home page instead of answering. Check that Instagram is still logged in, then press Resume.',
  ],
  ['html_response', 'Instagram answered with a web page instead of data.'],
]);
const MAX_MESSAGE_CHARS = 160;

/** The words for the red banner when a hard stop's raw reason (from `classifyResponse`) stopped the requests. */
export function hardStopReason(raw: string): string {
  const known = HARD_STOP_WORDS.get(raw);
  if (known !== undefined) return known;
  const status = /^http_(\d{3})$/.exec(raw);
  if (status)
    return `Instagram refused a request (HTTP ${status[1]}). Open Instagram in Chrome to check your account, then press Resume.`;
  const letters = [...raw.trim()];
  if (letters.length === 0)
    return 'Instagram stopped the requests. Open Instagram in Chrome to check your account, then press Resume.';
  const quoted = letters.length > MAX_MESSAGE_CHARS ? `${letters.slice(0, MAX_MESSAGE_CHARS).join('')}…` : letters.join('');
  const stop = /[.!?…]$/.test(quoted) ? '' : '.';
  return `Instagram said: ${quoted}${stop} Check your account in Chrome, wait a while, then press Resume.`;
}
