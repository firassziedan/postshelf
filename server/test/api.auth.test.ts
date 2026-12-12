import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { createFileVaultCheck, readFdesetupStatus } from '../src/auth/fileVault.ts';
import { hashToken } from '../src/auth/sessions.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { SESSION_COOKIE } from '../src/http/authGuard.ts';
import { buildTestApp, LOCK_PASSWORD, lockLibrary, openSession, seedLibrary, serveTestApp, tempDir, until } from './helpers.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { createFakeClock } from './support/fakeClock.ts';

// The password lock's routes (/api/auth/*), its cookie, its effect on caching and on open event streams, FileVault's
// reading and `npm run password:reset`. The guard itself is tested route by route in api.authGuard.test.ts, and the
// forget route (A12d) in api.authForget.test.ts.

const PASSWORD = 'violet harbor at dusk';
const OTHER = 'a quiet lighthouse keeper';
const WRONG = 'not the password at all';
const ATTRIBUTES = 'Path=/; HttpOnly; SameSite=Strict; Secure';
const SESSION = new RegExp(`^${SESSION_COOKIE}=([A-Za-z0-9_-]{43}); ${ATTRIBUTES}$`);
const PERSISTENT = new RegExp(`^${SESSION_COOKIE}=([A-Za-z0-9_-]{43}); ${ATTRIBUTES}; Max-Age=2592000$`);
const CLEARED = `${SESSION_COOKIE}=; ${ATTRIBUTES}; Max-Age=0`;
const CLEAR_CACHE = '"cache"';
const LOCKED = { error: 'The dashboard is locked.', code: 'LOCKED' };
const BAD_PASSWORD = { error: "That password isn't right.", code: 'BAD_PASSWORD' };

type Res = Awaited<ReturnType<FastifyInstance['inject']>>;

/** A test app (port `port`) and requests to it, carrying `cookie` when given. */
function client(app: FastifyInstance, port = 4317) {
  const headers = (cookie?: string) => ({ host: `127.0.0.1:${port}`, 'x-requested-by': 'postshelf', ...(cookie ? { cookie } : {}) });
  return {
    get: (url: string, cookie?: string) => app.inject({ url, headers: headers(cookie) }),
    send: (method: 'POST' | 'PUT', url: string, payload?: object, cookie?: string) =>
      app.inject({ method, url, payload, headers: headers(cookie) }),
  };
}

/** The cookie a response set, as a `cookie` request header, after checking its attributes against `shape`. */
function cookieFrom(res: Res, shape = SESSION): string {
  const header = String(res.headers['set-cookie']);
  const token = shape.exec(header)?.[1] ?? assert.fail(`unexpected Set-Cookie: ${header}`);
  return `${SESSION_COOKIE}=${token}`;
}

function assertAnswer(res: Res, status: number, body?: object) {
  assert.equal(res.statusCode, status, res.body);
  if (body !== undefined) assert.deepEqual(res.json(), body);
}

const setting = (db: Database, key: string) =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;

/** Opens `/api/events` over a real socket, with `cookie` when given. */
function openEvents(port: number, cookie?: string) {
  return new Promise<{ status: number; ended: () => boolean; close(): void }>((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...(cookie ? { cookie } : {}) };
    const req = httpGet({ host: '127.0.0.1', port, path: '/api/events', headers }, (res) => {
      let ended = false;
      res.resume();
      res.once('close', () => (ended = true));
      resolve({ status: res.statusCode ?? 0, ended: () => ended, close: () => req.destroy() });
    });
    req.on('error', reject);
  });
}

test('the whole lifecycle, with the cookie and Clear-Site-Data each answer gives', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const { get, send } = client(app);
  assertAnswer(await get('/api/auth/status'), 200, { enabled: false, unlocked: true, lockAfter: '30m' });
  assertAnswer(await send('POST', '/api/auth/login', { password: PASSWORD }), 409, { error: 'The password lock is off.', code: 'NOT_ENABLED' });
  assertAnswer(await send('POST', '/api/auth/enable', { newPassword: 'too short' }), 400, {
    error: 'Use at least 15 characters. A short phrase is easiest to remember.',
    code: 'WEAK_PASSWORD',
    reason: 'TOO_SHORT',
  });

  // Turning the lock on keeps this browser signed in, with a cookie that ends with the browser.
  const enabled = await send('POST', '/api/auth/enable', { newPassword: PASSWORD });
  assertAnswer(enabled, 204);
  assert.equal(enabled.headers['clear-site-data'], CLEAR_CACHE);
  const first = cookieFrom(enabled);
  assertAnswer(await get('/api/auth/status', first), 200, { enabled: true, unlocked: true, lockAfter: '30m' });
  assertAnswer(await get('/api/posts', first), 200);
  assertAnswer(await send('POST', '/api/auth/enable', { newPassword: OTHER }, first), 409, {
    error: 'The password lock is already on.',
    code: 'ALREADY_ENABLED',
  });

  const out = await send('POST', '/api/auth/logout', undefined, first);
  assertAnswer(out, 204);
  assert.equal(out.headers['set-cookie'], CLEARED);
  assert.equal(out.headers['clear-site-data'], CLEAR_CACHE);
  assertAnswer(await get('/api/posts', first), 401, LOCKED);
  assertAnswer(await get('/api/auth/status', first), 200, { enabled: true, unlocked: false });

  // A wrong password is BAD_PASSWORD, never LOCKED, so the page that asked does not lock itself.
  const wrong = await send('POST', '/api/auth/login', { password: WRONG });
  assertAnswer(wrong, 401, BAD_PASSWORD);
  assert.equal(wrong.headers['set-cookie'], undefined);
  assert.equal(wrong.headers['clear-site-data'], undefined);
  // A successful login drops what a browser cached for good before the lock went on (A12a).
  const login = await send('POST', '/api/auth/login', { password: PASSWORD });
  assertAnswer(login, 204);
  assert.equal(login.headers['clear-site-data'], CLEAR_CACHE);
  const second = cookieFrom(login);

  assertAnswer(await send('POST', '/api/auth/change', { currentPassword: WRONG, newPassword: OTHER }, second), 401, BAD_PASSWORD);
  const changed = await send('POST', '/api/auth/change', { currentPassword: PASSWORD, newPassword: OTHER }, second);
  assertAnswer(changed, 204);
  // No Clear-Site-Data on a change (A12b): the browser cleared its cache at its login or enable, and Chrome would hold
  // the answer, and its new cookie, while it clears it again.
  assert.equal(changed.headers['clear-site-data'], undefined);
  const third = cookieFrom(changed);
  assertAnswer(await get('/api/posts', second), 401, LOCKED);
  assertAnswer(await get('/api/posts', third), 200);

  const invalid = await send('PUT', '/api/auth/lock-after', { currentPassword: OTHER, lockAfter: '1h' }, third);
  assertAnswer(invalid, 400);
  assert.equal(invalid.json().code, 'INVALID_LOCK_AFTER');
  const kept = await send('PUT', '/api/auth/lock-after', { currentPassword: OTHER, lockAfter: '30d' }, third);
  assertAnswer(kept, 204);
  assert.equal(kept.headers['clear-site-data'], undefined);
  const fourth = cookieFrom(kept, PERSISTENT);
  assertAnswer(await get('/api/posts', third), 401, LOCKED);
  assertAnswer(await get('/api/auth/status', fourth), 200, { enabled: true, unlocked: true, lockAfter: '30d' });
  cookieFrom(await send('POST', '/api/auth/login', { password: OTHER }), PERSISTENT);
  const eight = await send('PUT', '/api/auth/lock-after', { currentPassword: OTHER, lockAfter: '8h' }, fourth);
  const fifth = cookieFrom(eight);

  assertAnswer(await send('POST', '/api/auth/disable', { currentPassword: PASSWORD }, fifth), 401, BAD_PASSWORD);
  const off = await send('POST', '/api/auth/disable', { currentPassword: OTHER }, fifth);
  assertAnswer(off, 204);
  assert.equal(off.headers['set-cookie'], CLEARED);
  assert.equal(off.headers['clear-site-data'], undefined);
  assertAnswer(await get('/api/posts'), 200);
  assertAnswer(await get('/api/auth/status'), 200, { enabled: false, unlocked: true, lockAfter: '8h' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM auth_sessions').get()?.n, 0);
});

test('login is a write: it needs the CSRF header and our Origin, and a refused one costs no attempt', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  await lockLibrary(db);
  const login = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: WRONG }, headers: { host: '127.0.0.1:4317', ...headers } });
  assertAnswer(await login({}), 403, { error: 'Missing x-requested-by header', code: 'FORBIDDEN' });
  const csrf = { 'x-requested-by': 'postshelf' };
  assertAnswer(await login({ ...csrf, origin: 'http://evil.example' }), 403, { error: 'Origin not allowed', code: 'FORBIDDEN' });
  assertAnswer(await login({ ...csrf, 'sec-fetch-site': 'cross-site' }), 403, { error: 'Cross-site request', code: 'FORBIDDEN' });
  assert.equal(setting(db, 'auth.failures'), undefined);
  assertAnswer(await login({ ...csrf, origin: 'http://localhost:5173' }), 401, BAD_PASSWORD);
  assert.equal(setting(db, 'auth.failures'), '1');
});

test('bodies are checked exactly: no extra fields, passwords of at most 1024 characters, 4 KiB at most', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const { send } = client(app);
  // A password the body takes but the policy does not is the policy's answer, never a generic validation error.
  const tooLong = { error: 'Use at most 256 characters.', code: 'WEAK_PASSWORD', reason: 'TOO_LONG' };
  assertAnswer(await send('POST', '/api/auth/enable', { newPassword: 'x'.repeat(300) }), 400, tooLong);
  const { cookie } = await lockLibrary(db);
  for (const [url, body] of [
    ['/api/auth/login', { password: LOCK_PASSWORD, remember: true }],
    ['/api/auth/login', { password: 'x'.repeat(1025) }],
    ['/api/auth/login', { password: 15 }],
    ['/api/auth/change', { currentPassword: LOCK_PASSWORD }],
    ['/api/auth/disable', {}],
  ] as const)
    assertAnswer(await send('POST', url, body, cookie), 400);
  assertAnswer(await send('PUT', '/api/auth/lock-after', { currentPassword: LOCK_PASSWORD, lockAfter: 30 }, cookie), 400);
  assertAnswer(await send('POST', '/api/auth/login', { password: 'x'.repeat(4100) }), 413);
  assert.equal(setting(db, 'auth.failures'), undefined, 'none of them reached a password check');

  // At the limits, a body gets through: the largest one (two passwords of 1000 two-byte letters, 4039 bytes) reaches
  // the policy, and a 1024-character password is checked, and wrong.
  const arabic = 'ش'.repeat(1000);
  assertAnswer(await send('POST', '/api/auth/change', { currentPassword: arabic, newPassword: arabic }, cookie), 400, tooLong);
  assertAnswer(await send('POST', '/api/auth/login', { password: 'x'.repeat(1024) }), 401, BAD_PASSWORD);
  assert.equal(setting(db, 'auth.failures'), '1');
});

test("the throttle's wait is a 429 with retryAt and Retry-After, on every password check", async (t) => {
  const clock = createFakeClock();
  const { app, db } = await buildTestApp({ clock });
  t.after(() => app.close());
  const { cookie } = await lockLibrary(db, clock.now());
  db.prepare("INSERT INTO settings (key, value) VALUES ('auth.failures', '6'), ('auth.lastFailureAt', ?)").run(String(clock.now()));
  await clock.advance(15_500);
  const { send } = client(app);
  const retryAt = clock.now() - 15_500 + 60_000; // the sixth failure waits 60 s
  for (const [method, url, body] of [
    ['POST', '/api/auth/login', { password: LOCK_PASSWORD }],
    ['POST', '/api/auth/change', { currentPassword: LOCK_PASSWORD, newPassword: OTHER }],
    ['POST', '/api/auth/disable', { currentPassword: LOCK_PASSWORD }],
    ['PUT', '/api/auth/lock-after', { currentPassword: LOCK_PASSWORD, lockAfter: '8h' }],
  ] as const) {
    const res = await send(method, url, body, cookie);
    assertAnswer(res, 429, { error: 'Too many wrong tries. Try again later.', code: 'TOO_MANY_ATTEMPTS', retryAt });
    assert.equal(res.headers['retry-after'], '45', url);
    assert.equal(res.headers['clear-site-data'], undefined, url);
  }
});

test('only the activity ping moves the idle time: reads and the event stream do not', async (t) => {
  const clock = createFakeClock();
  const { app, db, port } = await serveTestApp(t, { clock });
  const { cookie, token } = await lockLibrary(db, clock.now());
  const { get, send } = client(app, port);
  const lastActive = () => db.prepare('SELECT last_active_at AS at FROM auth_sessions WHERE token_hash = ?').get(hashToken(token))?.at;
  const start = clock.now();
  await clock.advance(20 * 60_000);
  assertAnswer(await get('/api/posts', cookie), 200);
  assertAnswer(await get('/api/instagram/status', cookie), 200);
  assertAnswer(await get('/api/auth/status', cookie), 200);
  const stream = await openEvents(port, cookie);
  t.after(() => stream.close());
  assert.equal(stream.status, 200);
  assert.equal(lastActive(), start);
  const ping = await send('POST', '/api/auth/activity', undefined, cookie);
  assertAnswer(ping, 204);
  assert.equal(ping.headers['clear-site-data'], undefined);
  assert.equal(lastActive(), clock.now());
  await clock.advance(29 * 60_000);
  assertAnswer(await get('/api/posts', cookie), 200);
  await clock.advance(60_000);
  assertAnswer(await get('/api/posts', cookie), 401, LOCKED); // 30 minutes after the last activity
  assertAnswer(await send('POST', '/api/auth/activity', undefined, cookie), 401, LOCKED);
});

test('a thumbnail is never stored while the lock is on, and cached for good while it is off', async (t) => {
  const { app, db, config } = await buildTestApp();
  t.after(() => app.close());
  mkdirSync(config.thumbsDir, { recursive: true });
  writeFileSync(join(config.thumbsDir, 'P1.jpg'), JPEG_BYTES);
  const url = `/api/posts/${seedLibrary(db).p1}/thumb?v=1`;
  const thumb = (headers: Record<string, string> = {}) => app.inject({ url, headers: { host: '127.0.0.1:4317', ...headers } });

  const open = await thumb();
  assert.equal(open.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(open.headers.etag, undefined);

  // A stored copy can be read with no request at all (`cache: 'only-if-cached'`), on a page locked by then (A12c): so
  // no copy is kept, and a browser that offers one it kept from before gets the picture again, never a 304.
  const { cookie } = await lockLibrary(db);
  for (const ifNoneMatch of ['', '*', 'W/"1f4-19a2b3c4d5e"']) {
    const res = await thumb({ cookie, ...(ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}) });
    assertAnswer(res, 200);
    assert.equal(res.headers['cache-control'], 'no-store', ifNoneMatch);
    assert.equal(res.headers.etag, undefined, ifNoneMatch);
    assert.deepEqual(res.rawPayload, JPEG_BYTES);
  }
  assertAnswer(await thumb({ 'if-none-match': '*' }), 401, LOCKED); // the guard comes first

  db.prepare("DELETE FROM settings WHERE key = 'auth.passwordHash'").run();
  const off = await thumb({ 'if-none-match': '*' });
  assertAnswer(off, 200);
  assert.equal(off.headers['cache-control'], 'private, max-age=31536000, immutable');
});

/** Opens `/api/events` on `port` and expects it to stay open; closed when the test ends. */
async function openStream(t: TestContext, port: number, cookie?: string) {
  const stream = await openEvents(port, cookie);
  t.after(() => stream.close());
  assert.equal(stream.status, 200);
  return stream;
}

test('an event stream ends at once when its session logs out, and every stream when every session ends', { timeout: 15_000 }, async (t) => {
  // A sweep that cannot run during the test: whatever ends here ended because the auth service announced it.
  const { app, db, port } = await serveTestApp(t, { sessionSweepMs: 60_000 });
  const { send } = client(app, port);

  // Turning the lock on ends the streams opened while it was off: they have no session. The browser that turned it on
  // reconnects with the cookie it got.
  const before = await openStream(t, port);
  const owner = cookieFrom(await send('POST', '/api/auth/enable', { newPassword: PASSWORD }));
  await until(() => before.ended());

  const others = [openSession(db).cookie, openSession(db).cookie];
  const [mine, ...theirs] = await Promise.all([owner, ...others].map((cookie) => openStream(t, port, cookie)));
  assertAnswer(await send('POST', '/api/auth/logout', undefined, owner), 204);
  await until(() => mine.ended());
  assert.deepEqual(theirs.map((s) => s.ended()), [false, false], 'the other sessions keep theirs');

  // A new password, a new lock-after and turning the lock off each end every stream, the asking browser's included.
  let cookie = others[0];
  let streams = theirs;
  for (const [method, url, body] of [
    ['POST', '/api/auth/change', { currentPassword: PASSWORD, newPassword: OTHER }],
    ['PUT', '/api/auth/lock-after', { currentPassword: OTHER, lockAfter: '8h' }],
    ['POST', '/api/auth/disable', { currentPassword: OTHER }],
  ] as const) {
    const res = await send(method, url, body, cookie);
    assertAnswer(res, 204);
    await until(() => streams.every((s) => s.ended()));
    if (url === '/api/auth/disable') break;
    cookie = cookieFrom(res);
    streams = await Promise.all([cookie, openSession(db).cookie].map((c) => openStream(t, port, c)));
  }
});

test('the sweep ends a stream whose session expired, and one without a session while the lock is on; with it off, none', { timeout: 15_000 }, async (t) => {
  const { app, db, port } = await serveTestApp(t, { sessionSweepMs: 20 });
  const { send } = client(app, port);
  const fiveSweeps = () => sleep(100);

  const unlocked = await openStream(t, port);
  await fiveSweeps();
  assert.equal(unlocked.ended(), false, 'with the lock off the sweep leaves every stream alone');

  // Turned on behind the server's back, with nothing announced: the sweep ends the stream that has no session.
  const a = await lockLibrary(db);
  await until(() => unlocked.ended());
  const refused = await openEvents(port);
  refused.close();
  assert.equal(refused.status, 401);

  const b = openSession(db);
  const [mine, theirs] = await Promise.all([a.cookie, b.cookie].map((cookie) => openStream(t, port, cookie)));
  db.prepare('UPDATE auth_sessions SET expires_at = 1 WHERE token_hash = ?').run(hashToken(b.token));
  await until(() => theirs.ended());
  await fiveSweeps();
  assert.equal(mine.ended(), false, 'a live session keeps its stream');

  assertAnswer(await send('POST', '/api/auth/disable', { currentPassword: LOCK_PASSWORD }, a.cookie), 204);
  await until(() => mine.ended());
  const again = await openStream(t, port);
  await fiveSweeps();
  assert.equal(again.ended(), false, 'with the lock off again the sweep leaves every stream alone');
});

test('a sweep that cannot read the sessions ends every stream, and the server stays up', { timeout: 15_000 }, async (t) => {
  const { db, port } = await serveTestApp(t, { sessionSweepMs: 20 });
  const errors = t.mock.method(console, 'error', () => {});
  const stream = await openStream(t, port);
  db.close(); // every read of the lock state now throws, inside the sweep's timer
  await until(() => stream.ended());
  await sleep(100); // more sweeps, with no stream left to check
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.deepEqual(await health.json(), { ok: true });
  const logged = errors.mock.calls.filter((call) => call.arguments[0] === "Server events: could not check the streams' sessions; ending them:");
  assert.equal(logged.length, 1, 'once: a sweep with no stream reads nothing');
});

test('a sweep whose session check throws ends every stream and logs it once, and the server stays up', { timeout: 15_000 }, async (t) => {
  const { auth, db, port } = await serveTestApp(t, { sessionSweepMs: 20 });
  const errors = t.mock.method(console, 'error', () => {});
  const { cookie } = await lockLibrary(db);
  const stream = await openStream(t, port, cookie);
  t.mock.method(auth, 'isLive', () => {
    throw new Error('database is locked');
  });
  await until(() => stream.ended());
  await sleep(100); // more sweeps, with no stream left to check
  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.deepEqual(await health.json(), { ok: true });
  const logged = errors.mock.calls.filter((call) => call.arguments[0] === "Server events: could not check the streams' sessions; ending them:");
  assert.equal(logged.length, 1);
  assert.equal((logged[0]?.arguments[1] as Error).message, 'database is locked');
});

test('FileVault is read once, and shown only to an unlocked browser or while the lock is off', async (t) => {
  assert.equal(readFdesetupStatus('FileVault is On.\n'), 'on');
  assert.equal(readFdesetupStatus('FileVault is Off.\n'), 'off');
  for (const out of ['', 'FileVault is On.\nEncryption in progress: Percent completed = 40\n', 'FileVault is Off, but will be enabled after the next restart.\n'])
    assert.equal(readFdesetupStatus(out), 'unknown', out);
  let runs = 0;
  const check = createFileVaultCheck(async () => {
    runs += 1;
    return 'FileVault is On.\n';
  });
  assert.deepEqual(await Promise.all([check(), check(), check()]), ['on', 'on', 'on']);
  assert.equal(runs, 1);
  assert.equal(await createFileVaultCheck(async () => null)(), 'unknown');
  assert.equal(await createFileVaultCheck(() => Promise.reject(new Error('no fdesetup')))(), 'unknown');

  const { app, db } = await buildTestApp({ fileVault: async () => 'off' });
  t.after(() => app.close());
  const { get } = client(app);
  assertAnswer(await get('/api/auth/status'), 200, { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'off' });
  const { cookie } = await lockLibrary(db);
  const locked = await get('/api/auth/status');
  assertAnswer(locked, 200, { enabled: true, unlocked: false });
  assert.equal(locked.headers['cache-control'], 'no-store');
  assertAnswer(await get('/api/auth/status', cookie), 200, { enabled: true, unlocked: true, lockAfter: '30m', fileVault: 'off' });
});

// ---- npm run password:reset ----

const RESET = fileURLToPath(new URL('../src/cli/resetPassword.ts', import.meta.url));
const runReset = (dataDir: string) => spawnSync(process.execPath, [RESET], { env: { ...process.env, IGD_DATA_DIR: dataDir }, encoding: 'utf8' });

/** A library on disk with the lock on, a throttle running, two sessions and the 30-day option. */
function lockedLibraryOnDisk(): string {
  const dir = tempDir();
  const db = openDatabase(join(dir, 'library.db'));
  migrate(db);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('auth.passwordHash', '$argon2id$x'), ('auth.failures', '7'), ('auth.lastFailureAt', '5'), ('auth.lockAfter', '30d')",
  ).run();
  openSession(db);
  openSession(db);
  db.close();
  return dir;
}

function readLibrary(dir: string) {
  const db = openDatabase(join(dir, 'library.db'));
  try {
    const settings = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'auth.%' ORDER BY key").all();
    const sessions = Number(db.prepare('SELECT count(*) AS n FROM auth_sessions').get()?.n);
    const version = Number(db.prepare('SELECT user_version AS n FROM pragma_user_version').get()?.n);
    return { settings: settings.map((row) => ({ ...row })), sessions, version };
  } finally {
    db.close();
  }
}

const mode = (path: string) => statSync(path).mode & 0o777;

test('password:reset turns the lock off: the hash, the throttle and every session go, the lock-after stays', () => {
  const dir = lockedLibraryOnDisk();
  chmodSync(dir, 0o755); // as the usual umask makes them, before this version
  chmodSync(join(dir, 'library.db'), 0o644);
  const run = runReset(dir);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'The password lock is off. Open Settings to set a new password.\n');
  assert.deepEqual(readLibrary(dir), { settings: [{ key: 'auth.lockAfter', value: '30d' }], sessions: 0, version: MIGRATIONS.length });
  assert.equal(existsSync(join(dir, 'server.lock')), false, 'the data-dir lock is released');
  assert.deepEqual([mode(dir), mode(join(dir, 'library.db'))], [0o700, 0o600], "the library is this macOS user's alone");
});

test('password:reset refuses while a process holds the library, says when its lock file may go, and touches nothing', () => {
  // The test process is alive for as long as the CLI runs, which is all a running server has to be. pid 1 is root's,
  // which this user may not signal: no dashboard on this user's library.
  for (const pid of [process.pid, 1]) {
    const dir = lockedLibraryOnDisk();
    const before = readLibrary(dir);
    const lock = join(dir, 'server.lock');
    writeFileSync(lock, JSON.stringify({ pid, startedAt: 1 }));
    const run = runReset(dir);
    assert.equal(run.status, 1);
    const why = pid === 1
      ? `Another process holds ${lock}. If no dashboard is running, delete that file and try again.`
      : 'the dashboard is running on this library. Stop the dashboard first.';
    assert.equal(run.stderr, `error: ${why}\n`);
    assert.equal(run.stdout, '');
    assert.deepEqual(readLibrary(dir), before);
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, pid, 'the lock file stays');
  }
});

test('password:reset refuses a data dir with no library, and makes nothing there', () => {
  const empty = tempDir();
  const missing = join(tempDir(), 'missing');
  for (const dir of [empty, missing]) {
    const run = runReset(dir);
    assert.equal(run.status, 1);
    assert.equal(run.stderr, `error: No library at ${dir}.\n`);
    assert.equal(run.stdout, '');
  }
  assert.deepEqual(readdirSync(empty), [], 'no library.db and no lock file');
  assert.equal(existsSync(missing), false);
});

test('password:reset migrates an older library first, with a backup, as the import does', () => {
  const dir = tempDir();
  const db = openDatabase(join(dir, 'library.db'));
  migrate(db, undefined, MIGRATIONS.slice(0, 2));
  db.close();
  const run = runReset(dir);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readLibrary(dir).version, MIGRATIONS.length);
  const backup = readdirSync(join(dir, 'backups')).find((name) => name.endsWith('-migration.db')) ?? assert.fail('no backup');
  assert.deepEqual([mode(join(dir, 'backups')), mode(join(dir, 'backups', backup))], [0o700, 0o600], 'made for this user alone');
});
