import assert from 'node:assert/strict';
import { test } from 'node:test';
import { igFetch, igUserIdOnly } from '../lib/igFetch.js';
import { readAnswer } from '../lib/protocol.js';
import { stubGlobal } from './support/fakes.js';

const CSRF = 'CsrfSecret123';
const SESSION = '4242%3ASessionSecret456%3A27';
const CLAIM = 'hmac.AR3ClaimSecret789';
const COOKIES = `mid=ZxYz; csrftoken=${CSRF}; ds_user_id=4242; sessionid=${SESSION}; rur="CLN\\0544242"`;
const PATH = '/api/v1/feed/saved/posts/?count=50&max_id=QVFE%2Babc';
const BODY = '{"items":[],"more_available":false,"status":"ok"}';

/** What a `fetch` Response gives the code: status, final URL, redirect flag, headers and a text body. */
function answer({ status = 200, url = `https://www.instagram.com${PATH}`, redirected = false, type = 'application/json; charset=utf-8', body = BODY } = {}) {
  const headers = new Map([
    ['content-type', type],
    ['set-cookie', `csrftoken=${CSRF}; Path=/`],
    ['x-ig-set-www-claim', CLAIM],
  ]);
  return { status, url, redirected, headers: { get: (name) => headers.get(name.toLowerCase()) ?? null }, text: async () => body };
}

/** An instagram.com page as the injected code sees it: its origin, its cookies, its sessionStorage and `fetch`. */
function stubPage(t, { origin = 'https://www.instagram.com', cookie = COOKIES, claim = CLAIM, respond = () => answer() } = {}) {
  const requests = [];
  stubGlobal(t, 'location', { origin });
  stubGlobal(t, 'document', { cookie });
  stubGlobal(t, 'sessionStorage', { getItem: (key) => (key === 'www-claim-v2' ? claim : null) });
  stubGlobal(t, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return respond(url, init);
  });
  return requests;
}

const HEADERS = {
  'X-IG-App-ID': '936619743392459',
  'X-ASBD-ID': '129477',
  'X-CSRFToken': CSRF,
  'X-IG-WWW-Claim': CLAIM,
  'X-Requested-With': 'XMLHttpRequest',
  Accept: '*/*',
};

test('igFetch sends one same-origin GET with exactly the web app headers', async (t) => {
  const requests = stubPage(t);
  await igFetch(PATH);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, PATH);
  const { signal, ...init } = requests[0].init;
  assert.deepEqual(init, { method: 'GET', credentials: 'include', headers: HEADERS });
  assert.ok(signal instanceof AbortSignal);
});

/** Replaces `AbortSignal.timeout` for one test with signals the test aborts by hand, recording each delay. */
function stubTimeoutSignals(t) {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const made = [];
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true,
    writable: true,
    value: (ms) => {
      const controller = new AbortController();
      made.push({ ms, controller });
      return controller.signal;
    },
  });
  t.after(() => Object.defineProperty(AbortSignal, 'timeout', original));
  return made;
}

test('a fetch that hangs is given up after 25 s, as status 0 with the account', async (t) => {
  const timeouts = stubTimeoutSignals(t);
  let started = false;
  stubPage(t, {
    // Never answers: it only ends when its signal aborts, as a real fetch does.
    respond: (_url, init) =>
      new Promise((_resolve, reject) => {
        started = true;
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
  });
  let settled = false;
  const pending = igFetch(PATH).finally(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, true);
  assert.equal(settled, false);
  assert.deepEqual(
    timeouts.map(({ ms }) => ms),
    [25_000],
  );
  timeouts[0].controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  assert.deepEqual(await pending, {
    response: { status: 0, finalUrl: '', redirected: false, contentType: '', body: '' },
    igUserId: '4242',
  });
});

test('the 25 s limit survives serialization: it is a constant inside igFetch', async (t) => {
  const timeouts = stubTimeoutSignals(t);
  stubPage(t);
  const rebuilt = new Function(`return (${igFetch.toString()});`)();
  await rebuilt(PATH);
  assert.deepEqual(
    timeouts.map(({ ms }) => ms),
    [25_000],
  );
});

test('igFetch sends the claim as 0 before Instagram has set one', async (t) => {
  const requests = stubPage(t, { claim: null });
  await igFetch(PATH);
  assert.equal(requests[0].init.headers['X-IG-WWW-Claim'], '0');
});

test('igFetch passes the answer through and reports ds_user_id', async (t) => {
  const login = 'https://www.instagram.com/accounts/login/?next=%2Fapi%2Fv1%2Ffeed%2Fsaved%2Fposts%2F';
  stubPage(t, { respond: () => answer({ status: 200, url: login, redirected: true, type: 'text/html; charset="utf-8"', body: '<!DOCTYPE html>' }) });
  const result = await igFetch(PATH);
  assert.deepEqual(result, {
    response: { status: 200, finalUrl: login, redirected: true, contentType: 'text/html; charset="utf-8"', body: '<!DOCTYPE html>' },
    igUserId: '4242',
  });
});

test('igFetch never returns a cookie value, the claim or a response header', async (t) => {
  stubPage(t);
  const result = await igFetch(PATH);
  const text = JSON.stringify(result);
  for (const secret of [CSRF, SESSION, 'SessionSecret456', CLAIM, 'ZxYz', 'set-cookie'])
    assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(Object.keys(result), ['response', 'igUserId']);
  assert.deepEqual(Object.keys(result.response), ['status', 'finalUrl', 'redirected', 'contentType', 'body']);
});

test('igFetch cuts the body at 12 MiB', async (t) => {
  const limit = 12 * 1024 * 1024;
  stubPage(t, { respond: () => answer({ body: 'x'.repeat(limit + 10) }) });
  const result = await igFetch(PATH);
  assert.equal(result.response.body.length, limit);
});

test('a network error answers status 0 and still reports ds_user_id', async (t) => {
  stubPage(t, {
    respond: () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.deepEqual(await igFetch(PATH), {
    response: { status: 0, finalUrl: '', redirected: false, contentType: '', body: '' },
    igUserId: '4242',
  });
});

test('a logged-out page reports igUserId null, never an empty string', async (t) => {
  for (const cookie of [`csrftoken=${CSRF}`, `csrftoken=${CSRF}; ds_user_id=`, '']) {
    const requests = stubPage(t, { cookie });
    const result = await igFetch(PATH);
    assert.equal(result.igUserId, null, cookie);
    assert.equal(requests.length, 1);
  }
});

test('igFetch refuses anything that is not an Instagram API path, without fetching', async (t) => {
  const requests = stubPage(t);
  for (const path of ['https://evil.com/api/v1/feed/saved/posts/', '//evil.com/api/v1/x', '/accounts/edit/', '', 42, null])
    await assert.rejects(igFetch(path), /only/, String(path));
  assert.equal(requests.length, 0);
});

test('igUserIdOnly reads ds_user_id alone and fetches nothing', async (t) => {
  const requests = stubPage(t);
  assert.equal(igUserIdOnly(), '4242');
  stubGlobal(t, 'document', { cookie: `csrftoken=${CSRF}` });
  assert.equal(igUserIdOnly(), null);
  assert.equal(requests.length, 0);
});

test('both functions still work once serialized, as executeScript does with them', async (t) => {
  const rebuild = (fn) => new Function(`return (${fn.toString()});`)();
  const requests = stubPage(t);
  assert.deepEqual(await rebuild(igFetch)(PATH), await igFetch(PATH));
  assert.equal(requests.length, 2);
  assert.equal(rebuild(igUserIdOnly)(), '4242');
});

/** A page on `origin` whose cookies and sessionStorage count how often they are read. */
function stubOtherPage(t, origin) {
  const requests = stubPage(t, { origin });
  const reads = { cookie: 0, storage: 0 };
  stubGlobal(t, 'document', {
    get cookie() {
      reads.cookie += 1;
      return COOKIES;
    },
  });
  stubGlobal(t, 'sessionStorage', {
    getItem: () => {
      reads.storage += 1;
      return CLAIM;
    },
  });
  return { requests, reads };
}

const OTHER_ORIGINS = ['http://127.0.0.1:4317', 'https://instagram.com', 'https://www.instagram.com.evil.example', 'null', ''];

test('on any page but www.instagram.com, igFetch sends nothing and reads no cookie: status 0, no account, and why', async (t) => {
  for (const origin of OTHER_ORIGINS) {
    const { requests, reads } = stubOtherPage(t, origin);
    const result = await igFetch(PATH);
    assert.deepEqual(requests, [], origin);
    assert.deepEqual(reads, { cookie: 0, storage: 0 }, origin);
    assert.equal(result.igUserId, null, origin);
    assert.deepEqual({ ...result.response, body: '' }, { status: 0, finalUrl: '', redirected: false, contentType: '', body: '' }, origin);
    assert.match(result.response.body, /not on www\.instagram\.com/, origin);
    assert.deepEqual(readAnswer(result), result, 'an answer in the shape the server accepts');
  }
});

test('igUserIdOnly answers null on any page but www.instagram.com, without reading a cookie', async (t) => {
  for (const origin of OTHER_ORIGINS) {
    const { reads } = stubOtherPage(t, origin);
    assert.equal(igUserIdOnly(), null, origin);
    assert.equal(reads.cookie, 0, origin);
  }
});

test('a page with no location at all is not www.instagram.com either, and the check survives serialization', async (t) => {
  const rebuild = (fn) => new Function(`return (${fn.toString()});`)();
  const { requests, reads } = stubOtherPage(t, 'http://127.0.0.1:4317');
  for (const fn of [igFetch, rebuild(igFetch)]) assert.equal((await fn(PATH)).response.status, 0);
  assert.equal(rebuild(igUserIdOnly)(), null);
  stubGlobal(t, 'location', undefined);
  assert.equal((await igFetch(PATH)).igUserId, null);
  assert.equal(igUserIdOnly(), null);
  assert.deepEqual([requests.length, reads.cookie], [0, 0]);
});
