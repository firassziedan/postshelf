import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BridgeResponse } from '../../shared/instagram.ts';
import { classifyResponse, hardStopReason } from '../src/instagram/classify.ts';
import type { IgOutcome } from '../src/instagram/classify.ts';

const API = 'https://www.instagram.com/api/v1/feed/saved/posts/?count=50';
const JSON_TYPE = 'application/json; charset=utf-8';

/** A healthy JSON answer from the saved-feed endpoint, with whatever the test overrides. */
function response(over: Partial<BridgeResponse> = {}): BridgeResponse {
  return { status: 200, finalUrl: API, redirected: false, contentType: JSON_TYPE, body: '{"status":"ok"}', ...over };
}

const json = (value: unknown): string => JSON.stringify(value);

type Row = { name: string; res: BridgeResponse; want: IgOutcome };

// One or more rows per rule of the brief, in the order the rules apply. The rule number leads each name.
const ROWS: Row[] = [
  // 1. The fetch itself failed.
  { name: '1 status 0 (fetch failed)', res: response({ status: 0, finalUrl: '', contentType: '', body: '' }), want: { type: 'transient', reason: 'fetch_failed' } },
  { name: '1 status 0 wins over a login URL', res: response({ status: 0, finalUrl: 'https://www.instagram.com/accounts/login/' }), want: { type: 'transient', reason: 'fetch_failed' } },

  // 2. Redirected somewhere that is not the API.
  { name: '2 200 on the login page', res: response({ finalUrl: 'https://www.instagram.com/accounts/login/?next=%2Fapi%2Fv1%2Ffeed%2Fsaved%2Fposts%2F', redirected: true, contentType: 'text/html', body: '<html></html>' }), want: { type: 'hard_stop', reason: 'login_redirect' } },
  { name: '2 login page, JSON body', res: response({ finalUrl: 'https://www.instagram.com/accounts/login/', redirected: true }), want: { type: 'hard_stop', reason: 'login_redirect' } },
  { name: '2 login sub-page', res: response({ finalUrl: 'https://www.instagram.com/accounts/login/two_factor/', redirected: true }), want: { type: 'hard_stop', reason: 'login_redirect' } },
  { name: '2 challenge page', res: response({ finalUrl: 'https://www.instagram.com/challenge/action/AXG1/abc/', redirected: true }), want: { type: 'hard_stop', reason: 'challenge_redirect' } },
  { name: '2 bare /challenge/', res: response({ finalUrl: 'https://www.instagram.com/challenge/', redirected: true }), want: { type: 'hard_stop', reason: 'challenge_redirect' } },
  { name: '2 redirected to the home page', res: response({ finalUrl: 'https://www.instagram.com/', redirected: true }), want: { type: 'hard_stop', reason: 'home_redirect' } },
  { name: '2 home page with a query', res: response({ finalUrl: 'https://www.instagram.com/?next=x', redirected: true }), want: { type: 'hard_stop', reason: 'home_redirect' } },
  { name: '2 login redirect wins over 429', res: response({ status: 429, finalUrl: 'https://www.instagram.com/accounts/login/', redirected: true }), want: { type: 'hard_stop', reason: 'login_redirect' } },

  // 3. Too many requests.
  { name: '3 429 with JSON', res: response({ status: 429, body: json({ message: 'Please wait a few minutes before you try again.', status: 'fail' }) }), want: { type: 'rate_limited' } },
  { name: '3 429 with an empty body', res: response({ status: 429, body: '' }), want: { type: 'rate_limited' } },
  { name: '3 429 with an HTML body', res: response({ status: 429, contentType: 'text/html', body: '<html>slow down</html>' }), want: { type: 'rate_limited' } },

  { name: '3 429 with a benign message stays rate_limited', res: response({ status: 429, body: json({ message: 'Please wait', status: 'fail' }) }), want: { type: 'rate_limited' } },
  { name: '3 429 with feedback_required is a hard stop, not a retry', res: response({ status: 429, body: json({ message: 'feedback_required' }) }), want: { type: 'hard_stop', reason: 'feedback_required' } },
  { name: '3 429 with error_type challenge_required is a hard stop', res: response({ status: 429, body: json({ message: 'Too many', error_type: 'challenge_required' }) }), want: { type: 'hard_stop', reason: 'challenge_required' } },
  ...(['checkpoint_required', 'login_required'] as const).map((token): Row => ({ name: `3 429 with ${token} is a hard stop`, res: response({ status: 429, body: json({ message: token }) }), want: { type: 'hard_stop', reason: token } })),

  // 4. The body is not JSON.
  { name: '4 200 with <html>', res: response({ contentType: 'text/html; charset=utf-8', body: '<html><body>Log in</body></html>' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 body starts with < but claims JSON', res: response({ body: '<!DOCTYPE html><html></html>' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 leading whitespace before <', res: response({ body: '\n  <html></html>' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 HTML content type, plain text body', res: response({ contentType: 'text/html', body: 'Sorry' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 HTML beats a 500', res: response({ status: 500, contentType: 'text/html', body: '<html>error</html>' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 HTML beats a 404', res: response({ status: 404, contentType: 'text/html', body: '<html>gone</html>' }), want: { type: 'hard_stop', reason: 'html_response' } },
  { name: '4 200 with an empty body', res: response({ body: '' }), want: { type: 'transient', reason: 'unreadable_response' } },
  { name: '4 truncated JSON', res: response({ body: '{"items":[{"media"' }), want: { type: 'transient', reason: 'unreadable_response' } },
  { name: '4 plain text', res: response({ contentType: 'text/plain', body: 'upstream connect error' }), want: { type: 'transient', reason: 'unreadable_response' } },
  { name: '4 404 with an empty body is not "unavailable" (rule 4 comes first)', res: response({ status: 404, body: '' }), want: { type: 'transient', reason: 'unreadable_response' } },

  // 5. A refusal named in the JSON.
  ...(['checkpoint_required', 'challenge_required', 'feedback_required', 'login_required'] as const).flatMap((token): Row[] => [
    { name: `5 message ${token}`, res: response({ status: 400, body: json({ message: token, status: 'fail' }) }), want: { type: 'hard_stop', reason: token } },
    { name: `5 error_type ${token}`, res: response({ status: 400, body: json({ message: 'Anything', error_type: token, status: 'fail' }) }), want: { type: 'hard_stop', reason: token } },
  ]),
  { name: '5 feedback_required with spam, 400', res: response({ status: 400, body: '{"message":"feedback_required","spam":true}' }), want: { type: 'hard_stop', reason: 'feedback_required' } },
  { name: '5 login_required inside a 200', res: response({ body: json({ message: 'login_required', status: 'fail' }) }), want: { type: 'hard_stop', reason: 'login_required' } },
  { name: '5 login_required beats the 401 message', res: response({ status: 401, body: json({ message: 'login_required' }) }), want: { type: 'hard_stop', reason: 'login_required' } },
  { name: '5 error_type beats the 401 message', res: response({ status: 401, body: json({ message: 'Please wait', error_type: 'checkpoint_required' }) }), want: { type: 'hard_stop', reason: 'checkpoint_required' } },
  { name: '5 challenge_required beats a 500', res: response({ status: 500, body: json({ message: 'challenge_required' }) }), want: { type: 'hard_stop', reason: 'challenge_required' } },
  { name: '5 challenge_required beats a 404', res: response({ status: 404, body: json({ message: 'challenge_required' }) }), want: { type: 'hard_stop', reason: 'challenge_required' } },

  // 6. Unauthorised or forbidden.
  { name: '6 401 "Please wait a few minutes"', res: response({ status: 401, body: json({ message: 'Please wait a few minutes before you try again.', status: 'fail' }) }), want: { type: 'hard_stop', reason: 'Please wait a few minutes before you try again.' } },
  { name: '6 403 without a message', res: response({ status: 403, body: '{}' }), want: { type: 'hard_stop', reason: 'http_403' } },
  { name: '6 401 with a non-string message', res: response({ status: 401, body: json({ message: 7 }) }), want: { type: 'hard_stop', reason: 'http_401' } },
  { name: '6 403 "not authorized" is a stop, not "unavailable" (rule 6 comes first)', res: response({ status: 403, body: json({ message: 'Not authorized to view user' }) }), want: { type: 'hard_stop', reason: 'Not authorized to view user' } },

  // 7. Gone or hidden.
  { name: '7 404', res: response({ status: 404, body: json({ message: 'Sorry, this page isn\'t available.', status: 'fail' }) }), want: { type: 'unavailable', reason: 'Sorry, this page isn\'t available.' } },
  { name: '7 404 with no message', res: response({ status: 404, body: '{}' }), want: { type: 'unavailable', reason: 'http_404' } },
  { name: '7 400 "Media not found or unavailable"', res: response({ status: 400, body: json({ message: 'Media not found or unavailable', status: 'fail' }) }), want: { type: 'unavailable', reason: 'Media not found or unavailable' } },
  { name: '7 400 "deleted"', res: response({ status: 400, body: json({ message: 'This post was DELETED by its owner' }) }), want: { type: 'unavailable', reason: 'This post was DELETED by its owner' } },
  { name: '7 400 "not authorised" (British spelling)', res: response({ status: 400, body: json({ message: 'You are not authorised to view this' }) }), want: { type: 'unavailable', reason: 'You are not authorised to view this' } },
  { name: '7 400 "not authorized"', res: response({ status: 400, body: json({ message: 'Not authorized to view this media' }) }), want: { type: 'unavailable', reason: 'Not authorized to view this media' } },
  { name: '7 400 "private"', res: response({ status: 400, body: json({ message: 'This account is Private' }) }), want: { type: 'unavailable', reason: 'This account is Private' } },
  { name: '7 400 "unavailable"', res: response({ status: 400, body: json({ message: 'Content unavailable' }) }), want: { type: 'unavailable', reason: 'Content unavailable' } },

  // 8. The server failed.
  { name: '8 500', res: response({ status: 500, body: '{"message":"Internal"}' }), want: { type: 'transient', reason: 'http_500' } },
  { name: '8 502 with an empty object', res: response({ status: 502, body: '{}' }), want: { type: 'transient', reason: 'http_502' } },
  { name: '8 572', res: response({ status: 572, body: '{}' }), want: { type: 'transient', reason: 'http_572' } },
  { name: '8 503', res: response({ status: 503, body: '{"status":"fail"}' }), want: { type: 'transient', reason: 'http_503' } },

  // 9. Any other 4xx.
  { name: '9 400 with an unrelated message', res: response({ status: 400, body: json({ message: 'Something odd happened' }) }), want: { type: 'hard_stop', reason: 'http_400' } },
  { name: '9 400 with no message', res: response({ status: 400, body: '{}' }), want: { type: 'hard_stop', reason: 'http_400' } },
  { name: '9 405', res: response({ status: 405, body: '{}' }), want: { type: 'hard_stop', reason: 'http_405' } },
  { name: '9 410', res: response({ status: 410, body: '{}' }), want: { type: 'hard_stop', reason: 'http_410' } },
  { name: '9 422', res: response({ status: 422, body: '{}' }), want: { type: 'hard_stop', reason: 'http_422' } },

  // 10. A 2xx that says it failed.
  { name: '10 200 status fail', res: response({ body: json({ status: 'fail', message: 'Server hiccup' }) }), want: { type: 'transient', reason: 'Server hiccup' } },
  { name: '10 200 status fail, no message', res: response({ body: '{"status":"fail"}' }), want: { type: 'transient', reason: 'status_fail' } },
  { name: '10 202 status fail', res: response({ status: 202, body: '{"status":"fail"}' }), want: { type: 'transient', reason: 'status_fail' } },

  // 11. Everything else that is 2xx.
  { name: '11 200 ok', res: response({ body: '{"items":[],"status":"ok"}' }), want: { type: 'ok', data: { items: [], status: 'ok' } } },
  { name: '11 200 without a status field', res: response({ body: '{"items":[1]}' }), want: { type: 'ok', data: { items: [1] } } },
  { name: '11 201', res: response({ status: 201, body: '{"status":"ok"}' }), want: { type: 'ok', data: { status: 'ok' } } },
  { name: '11 a JSON array', res: response({ body: '[1,2]' }), want: { type: 'ok', data: [1, 2] } },
  { name: '11 JSON null', res: response({ body: 'null' }), want: { type: 'ok', data: null } },
  { name: '11 benign messages are still ok', res: response({ body: json({ status: 'ok', message: 'login_required_soon' }) }), want: { type: 'ok', data: { status: 'ok', message: 'login_required_soon' } } },

  // Not in the brief: a status that no rule covers (1xx, 3xx that fetch did not follow) is an unknown refusal.
  { name: '- 304 is treated as an unknown refusal', res: response({ status: 304, body: '{}' }), want: { type: 'hard_stop', reason: 'http_304' } },
  { name: '- 302 is treated as an unknown refusal', res: response({ status: 302, body: '{}' }), want: { type: 'hard_stop', reason: 'http_302' } },
];

test('classifyResponse: one row per rule, first match wins', () => {
  for (const { name, res, want } of ROWS) assert.deepEqual(classifyResponse(res), want, name);
});

test('hardStopReason words the three brief examples exactly', () => {
  assert.equal(
    hardStopReason('challenge_required'),
    "Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume.",
  );
  assert.equal(hardStopReason('login_redirect'), 'Instagram logged you out in Chrome. Log in again, then press Resume.');
  assert.equal(hardStopReason('html_response'), 'Instagram answered with a web page instead of data.');
});

test('hardStopReason words every reason classifyResponse can give', () => {
  const words = (raw: string) => hardStopReason(raw);
  assert.equal(words('checkpoint_required'), words('challenge_required'));
  assert.equal(words('challenge_redirect'), words('challenge_required'));
  assert.equal(words('login_required'), words('login_redirect'));
  assert.equal(
    words('feedback_required'),
    'Instagram blocked an action and asked to slow down. Wait a while, then press Resume.',
  );
  assert.equal(
    words('home_redirect'),
    'Instagram sent Chrome back to its home page instead of answering. Check that Instagram is still logged in, then press Resume.',
  );
  assert.equal(
    words('http_403'),
    'Instagram refused a request (HTTP 403). Open Instagram in Chrome to check your account, then press Resume.',
  );
  assert.equal(
    words('Please wait a few minutes before you try again.'),
    'Instagram said: Please wait a few minutes before you try again. Check your account in Chrome, wait a while, then press Resume.',
  );
  assert.equal(
    words(''),
    'Instagram stopped the requests. Open Instagram in Chrome to check your account, then press Resume.',
  );
  // A very long message from Instagram is cut so the banner stays readable.
  assert.ok(words('x'.repeat(500)).length < 300);
});

test('every hard stop that classifyResponse produces has user-facing words', () => {
  for (const { name, res } of ROWS) {
    const outcome = classifyResponse(res);
    if (outcome.type !== 'hard_stop') continue;
    const text = hardStopReason(outcome.reason);
    assert.match(text, /^Instagram /, name);
    assert.match(text, /\.$/, name);
  }
});
