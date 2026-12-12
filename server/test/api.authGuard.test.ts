import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FastifyInstance, HTTPMethods, RouteOptions } from 'fastify';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { readSessionCookie, SESSION_COOKIE } from '../src/http/authGuard.ts';
import { isApiPath } from '../src/http/security.ts';
import { buildTestApp, lockLibrary, openSession, serveTestApp, tempDir } from './helpers.ts';

// The password lock's guard (A11): with the lock on, every API route but the public six needs a live session. The
// routes are collected as the app registers them, so a route added later is covered without touching this file.

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };
const LOCKED = { error: 'The dashboard is locked.', code: 'LOCKED' };
/** The public routes, by method and pattern: a pattern alone is not public for another method. */
const PUBLIC = [
  'GET /api/health',
  'HEAD /api/health',
  'GET /api/auth/status',
  'HEAD /api/auth/status',
  'POST /api/auth/login',
  'POST /api/auth/forget',
  'POST /api/auth/passkey/login/options',
  'POST /api/auth/passkey/login',
  'GET /api/bridge',
  'GET /api/bridge/check',
  'HEAD /api/bridge/check',
];
const PUBLIC_PATHS = [...new Set(PUBLIC.map((route) => route.split(' ')[1]))];
const HOUR = 3_600_000;

type Route = { method: HTTPMethods; url: string };

/** A test app whose every registered route is listed in `routes`, one entry per method, HEAD included. */
async function collectingApp(opts: Parameters<typeof buildTestApp>[0] = {}) {
  const routes: Route[] = [];
  const onRoute = (route: RouteOptions) => {
    for (const method of [route.method].flat()) routes.push({ method, url: route.url });
  };
  const ctx = await buildTestApp({ ...opts, onRoute });
  return { ...ctx, routes };
}

/** The API's private routes (every `/api` one but the public ones), with sample params: `:id` and the like become 1. */
const privateRoutes = (routes: Route[]) =>
  routes
    .filter((r) => isApiPath(r.url) && !PUBLIC.includes(`${r.method} ${r.url}`))
    .map((r) => ({ method: r.method, url: r.url.replace(/:\w+/g, '1') }));

/** A temp folder holding a built web app: an index.html and a favicon. */
function webBuild(): string {
  const webDistDir = tempDir();
  writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(webDistDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  return webDistDir;
}

const request = (app: FastifyInstance, method: HTTPMethods, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { ...WRITE, ...headers } });

async function assertLocked(app: FastifyInstance, method: HTTPMethods, url: string, headers: Record<string, string> = {}) {
  const res = await request(app, method, url, headers);
  const what = `${method} ${url} ${JSON.stringify(headers)}`;
  assert.equal(res.statusCode, 401, what);
  assert.equal(res.headers['cache-control'], 'no-store', what);
  assert.equal(res.headers['x-frame-options'], 'DENY', what);
  assert.equal(res.headers['set-cookie'], undefined, what);
  if (method !== 'HEAD') assert.deepEqual(res.json(), LOCKED, what);
}

test('the route list comes from the app itself and holds every kind of route', async (t) => {
  const { app, routes } = await collectingApp({ config: { webDistDir: webBuild() } });
  t.after(() => app.close());
  const has = (method: string, url: string) => routes.some((r) => r.method === method && r.url === url);
  for (const route of PUBLIC) assert.ok(has(...(route.split(' ') as [string, string])), route);
  // The guard covers API paths only: a route anywhere else (a /thumbs or /media mount, say) would be public while the
  // lock is on. The app shell, served by the static plugin, is the one thing there.
  const outside = routes.filter((r) => !isApiPath(r.url)).map((r) => `${r.method} ${r.url}`);
  assert.deepEqual(outside.sort(), ['GET /*', 'HEAD /*'], 'only the app shell is served outside /api');
  assert.ok(has('GET', '/api/events') && has('HEAD', '/api/events'), 'the event stream and its HEAD twin');
  assert.ok(has('POST', '/api/imports'), 'a route of an encapsulated plugin');
  assert.ok(has('PUT', '/api/auth/lock-after') && has('POST', '/api/auth/logout'));
  assert.ok(has('DELETE', '/api/labels/:id') && has('PATCH', '/api/posts/:id'));
  assert.ok(privateRoutes(routes).length >= 50, `only ${privateRoutes(routes).length} private routes`);
});

test('with the lock on and no live session, every private API route answers 401 LOCKED, whatever the method or cookie', async (t) => {
  const { app, db, routes } = await collectingApp();
  t.after(() => app.close());
  const live = await lockLibrary(db);
  const expired = openSession(db, Date.now() - 13 * HOUR); // past its 12-hour absolute limit
  const cookies = {
    none: {},
    expired: { cookie: expired.cookie },
    forged: { cookie: `${SESSION_COOKIE}=${'A'.repeat(43)}` },
    'too long': { cookie: `${live.cookie}A` },
    'bad characters': { cookie: `${SESSION_COOKIE}=${'.'.repeat(43)}` },
    quoted: { cookie: `${SESSION_COOKIE}="${live.token}"` },
    'other name': { cookie: `igd_session=${live.token}` },
    'name prefix': { cookie: `x${SESSION_COOKIE}=${live.token}` },
    'first match is malformed': { cookie: `${SESSION_COOKIE}=bad; ${live.cookie}` },
  };
  for (const { method, url } of privateRoutes(routes))
    for (const headers of Object.values(cookies)) await assertLocked(app, method, url, headers);
});

test('percent-encoded paths, trailing slashes, OPTIONS and unknown API paths are locked too', async (t) => {
  const { app, db, routes } = await collectingApp({ config: { webDistDir: webBuild() } });
  t.after(() => app.close());
  await lockLibrary(db);
  for (const { method, url } of privateRoutes(routes)) {
    await assertLocked(app, method, url.replace('/api', '/%61pi'));
    await assertLocked(app, method, `${url}/`);
    await assertLocked(app, 'OPTIONS', url);
  }
  for (const url of PUBLIC_PATHS) {
    await assertLocked(app, 'GET', `${url}/`); // only the matched route pattern is public
    // An OPTIONS matches no route, so it is locked; on the bridge's paths the pairing-code guard refuses it even sooner.
    if (url.startsWith('/api/bridge')) assert.equal((await request(app, 'OPTIONS', url)).statusCode, 403, url);
    else await assertLocked(app, 'OPTIONS', url);
  }
  // A query is not part of the path: a bad escape there (`%ZZ`, a lone `%`) does not keep the path from being read.
  const unknown = ['/api', '/api/', '/api?x=1', '/api/nope', '/api/posts/1/x', '/%61pi/nope', '/%61pi', '/%61%70%69/nope'];
  for (const url of [...unknown, '/%61pi/nope?x=%ZZ', '/%61pi/nope?%', '/%61pi?%E0', '/api/nope?x=%ZZ'])
    for (const method of ['GET', 'HEAD', 'POST', 'DELETE'] as const) await assertLocked(app, method, url);
});

/** A private parametric route once per parameter, that one set to `value` and the others to 1. */
const eachParamAs = (routes: Route[], value: string) =>
  routes
    .filter((r) => isApiPath(r.url) && !PUBLIC.includes(`${r.method} ${r.url}`))
    .flatMap(({ method, url }) =>
      (url.match(/:\w+/g) ?? []).map((_, i) => {
        let n = 0;
        return { method, url: url.replace(/:\w+/g, () => (n++ === i ? value : '1')) };
      }),
    );

test('a parameter too long for the router is locked like an unknown path, with a web build or without', async (t) => {
  // Past 100 characters Fastify's router used to answer a parametric route itself (414), before every hook, while an
  // unknown path got the guard's 401: a locked server told which routes exist. The router's answer to a bad escape
  // comes before every hook too, so it must be the same for every path.
  for (const config of [{}, { webDistDir: webBuild() }]) {
    const { app, db, routes } = await collectingApp({ config });
    t.after(() => app.close());
    await lockLibrary(db);
    assert.ok(eachParamAs(routes, 'x').length >= 20, 'the parametric routes are all there');
    for (const long of ['a'.repeat(101), '%61'.repeat(101), 'a'.repeat(10_000)])
      for (const { method, url } of eachParamAs(routes, long)) {
        await assertLocked(app, method, url);
        await assertLocked(app, method, `/api/nope/${long}`);
      }
    const answer = async (method: HTTPMethods, url: string) => {
      const res = await request(app, method, url);
      return { status: res.statusCode, code: method === 'HEAD' ? null : res.json().code };
    };
    for (const { method, url } of eachParamAs(routes, '%ZZ'))
      assert.deepEqual(await answer(method, url), await answer(method, '/api/nope/%ZZ'), `${method} ${url}`);
  }
});

test('a long parameter reaches its route, which answers it as any other bad one, the lock off or unlocked', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const long = 'a'.repeat(101);
  const answers = async (headers: Record<string, string>) => {
    const asked = async (method: HTTPMethods, url: string) => (await request(app, method, url, headers)).json();
    assert.deepEqual(await asked('DELETE', `/api/labels/${long}`), { error: 'Label id must be a positive whole number', code: 'VALIDATION' });
    assert.deepEqual(await asked('GET', `/api/posts/${long}/thumb`), { error: 'Post id must be a positive whole number', code: 'VALIDATION' });
    assert.equal((await asked('GET', `/api/posts/${long}`)).code, 'NOT_FOUND');
  };
  await answers({});
  const { cookie } = await lockLibrary(db);
  await answers({ cookie });
});

test('a public path is public for its own methods only: a route added there later with another is locked', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const leaked = async () => ({ leaked: true });
  app.post('/api/auth/status', leaked);
  app.delete('/api/health', leaked);
  app.put('/api/auth/login', leaked);
  app.get('/api/auth/forget', leaked);
  app.post('/api/bridge/check', leaked);
  await lockLibrary(db);
  for (const [method, url] of [
    ['POST', '/api/auth/status'],
    ['DELETE', '/api/health'],
    ['PUT', '/api/auth/login'],
    ['GET', '/api/auth/forget'],
  ] as const)
    await assertLocked(app, method, url);
  const paired = { 'x-bridge-token': getPairingCode(db) };
  await assertLocked(app, 'POST', '/api/bridge/check', paired); // past the bridge's own guard, then locked
  assert.equal((await request(app, 'GET', '/api/bridge/check', paired)).statusCode, 200);
});

test('the session cookie is found among the cookies of other apps on this host, and only by its exact name', () => {
  // Cookies ignore the port, so the browser sends ours along with those of every other localhost dev server.
  const token = 'A'.repeat(43);
  const ours = `${SESSION_COOKIE}=${token}`;
  for (const header of [ours, `other=1; ${ours}`, `a=b;${ours}`, `${ours}; other=1`, `x=1; y=2; ${ours}; z=3`, ` ${ours} `])
    assert.equal(readSessionCookie(header), token, header);
  for (const header of [undefined, '', 'other=1', SESSION_COOKIE, `x${ours}`, `${SESSION_COOKIE}=bad; ${ours}`, `other=${token}`])
    assert.equal(readSessionCookie(header), null, String(header));
});

test('a lock state that cannot be read fails closed, and the error still leaves as { error, code }', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  db.close(); // every read of the lock state fails
  const res = await request(app, 'GET', '/api/posts');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.json(), { error: 'Internal server error', code: 'INTERNAL' });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual((await request(app, 'GET', '/api/health')).json(), { ok: true }, 'a public route needs no lock state');
});

test('an absolute-form request line, or one with a fragment, is locked as well, matched or not', async (t) => {
  const { db, port } = await serveTestApp(t, { config: { webDistDir: webBuild() } });
  await lockLibrary(db);
  // A raw request line: an HTTP client would turn the URL back into a path.
  const statusLine = (target: string) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () =>
        socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`),
      );
      let answer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => (answer += chunk));
      socket.on('end', () => resolve(answer.slice(0, answer.indexOf('\r\n'))));
      socket.on('error', reject);
    });
  for (const path of ['/api/posts', '/api/nope', '/%61pi/nope', '/%61pi/nope?x=%ZZ'])
    assert.equal(await statusLine(`http://127.0.0.1:${port}${path}`), 'HTTP/1.1 401 Unauthorized', path);
  assert.equal(await statusLine(`http://127.0.0.1:${port}/api/health`), 'HTTP/1.1 200 OK');
  // The router cuts a path at a fragment as it does at a query (an HTTP client never sends one, a raw line can).
  for (const target of ['/%61pi/nope#%ZZ', '/%61pi/nope#x', '/%61pi/posts#%ZZ', '/api/nope#'])
    assert.equal(await statusLine(target), 'HTTP/1.1 401 Unauthorized', target);
});

test('with the lock on the public routes, the app shell and the bridge check still answer as before', async (t) => {
  const { app, db } = await collectingApp({ config: { webDistDir: webBuild() } });
  t.after(() => app.close());
  await lockLibrary(db);

  assert.deepEqual((await request(app, 'GET', '/api/health')).json(), { ok: true });
  assert.equal((await request(app, 'GET', '/%61pi/health')).statusCode, 200);
  const status = await request(app, 'GET', '/api/auth/status');
  assert.equal(status.statusCode, 200);
  assert.deepEqual(status.json(), { enabled: true, unlocked: false });
  const login = await request(app, 'POST', '/api/auth/login', { 'content-type': 'application/json' });
  assert.equal(login.statusCode, 400, 'an empty body reaches the route and fails its validation');
  // The bridge keeps its pairing-code guard, whatever the lock says.
  const unpaired = await request(app, 'GET', '/api/bridge/check');
  assert.equal(unpaired.statusCode, 403);
  assert.equal(unpaired.json().code, 'FORBIDDEN');
  const paired = await request(app, 'GET', '/api/bridge/check', { 'x-bridge-token': getPairingCode(db) });
  assert.equal(paired.statusCode, 200);
  assert.equal((await request(app, 'GET', '/api/bridge')).statusCode, 403, 'the socket without its code');

  for (const url of ['/', '/folders/3', '/favicon.svg']) {
    const res = await request(app, 'GET', url);
    assert.equal(res.statusCode, 200, url);
    assert.notEqual(res.headers['cache-control'], 'no-store', url);
  }
  assert.match((await request(app, 'GET', '/favicon.svg')).body, /<svg/);
});

test('a live session opens every route, and with the lock off nothing answers differently from before', async (t) => {
  const { app, db, routes } = await collectingApp();
  t.after(() => app.close());
  // The event stream never ends by itself: it is tested over a real socket elsewhere.
  const sampled = privateRoutes(routes).filter((r) => r.url !== '/api/events');
  const SET_BY_ROUTE = new Set(['/api/instagram/pairing', '/api/instagram/pairing/regenerate']);

  // The lock's own routes are new; every other one answers exactly as it did before the lock existed.
  for (const { method, url } of sampled.filter((r) => !r.url.startsWith('/api/auth/'))) {
    const res = await request(app, method, url);
    const what = `${method} ${url}`;
    assert.notEqual(res.statusCode, 401, what);
    for (const header of ['set-cookie', 'clear-site-data', 'etag']) assert.equal(res.headers[header], undefined, `${what} ${header}`);
    assert.equal(res.headers['cache-control'], SET_BY_ROUTE.has(url) ? 'no-store' : undefined, what);
  }

  const { cookie } = await lockLibrary(db);
  // Cookies ignore the port: the browser sends those of other localhost apps along with ours, before or after it.
  const headers = [cookie, `other=1; ${cookie}`, `a=b;${cookie}`, `${cookie}; other=1`];
  for (const [i, { method, url }] of sampled.entries()) {
    if (url === '/api/auth/logout') continue; // it would end the session: api.auth.test.ts tests it
    const res = await request(app, method, url, { cookie: headers[i % headers.length] });
    const what = `${method} ${url}`;
    assert.notEqual(res.statusCode, 401, what);
    assert.equal(res.headers['cache-control'], 'no-store', `${what}: no answer may be cached while the lock is on`);
  }
  assert.equal((await request(app, 'GET', '/api/nope', { cookie })).statusCode, 404, 'unknown paths are a 404 once unlocked');
});
