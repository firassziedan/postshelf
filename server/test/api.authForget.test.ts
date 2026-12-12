import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE } from '../src/http/authGuard.ts';
import { buildTestApp, lockLibrary, openSession } from './helpers.ts';

// POST /api/auth/forget (A12d): a browser that sees the lock on for the first time asks for it, and its answer makes
// the browser drop its cache, the thumbnails stored for good while the lock was off among them. The rest of the lock's
// routes are in api.auth.test.ts.

const WRITE = { host: '127.0.0.1:4317', 'x-requested-by': 'postshelf' };

const forget = (app: FastifyInstance, headers: Record<string, string> = WRITE) =>
  app.inject({ method: 'POST', url: '/api/auth/forget', headers });

/** Everything the lock keeps on the server: its settings and its sessions, each with its idle time. */
const lockState = (db: Database) => ({
  settings: db.prepare("SELECT key, value FROM settings WHERE key LIKE 'auth.%' ORDER BY key").all().map((row) => ({ ...row })),
  sessions: db.prepare('SELECT * FROM auth_sessions ORDER BY token_hash').all().map((row) => ({ ...row })),
});

/** The answer every browser gets, with or without a session, the lock on or off: the cache cleared, nothing stored. */
function assertForgotten(res: Awaited<ReturnType<FastifyInstance['inject']>>, what: string) {
  assert.equal(res.statusCode, 204, `${what}: ${res.body}`);
  assert.equal(res.headers['clear-site-data'], '"cache"', what);
  assert.equal(res.headers['cache-control'], 'no-store', what);
  assert.equal(res.headers['set-cookie'], undefined, what);
  assert.equal(res.body, '', what);
}

test('a locked-out browser may ask: the answer clears its cache, is never stored, and reads or changes nothing', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  assertForgotten(await forget(app), 'the lock off');

  // Both sessions a minute old: a forget that moved either's idle time (only login and activity may, A9) shows, however
  // fast the requests run.
  const { cookie } = await lockLibrary(db, Date.now() - 60_000);
  openSession(db, Date.now() - 60_000); // another browser's
  db.prepare("INSERT INTO settings (key, value) VALUES ('auth.failures', '3'), ('auth.lastFailureAt', '5')").run();
  const before = lockState(db);
  assertForgotten(await forget(app), 'locked out: no cookie, public, never 401');
  assertForgotten(await forget(app, { ...WRITE, cookie: `${SESSION_COOKIE}=${'A'.repeat(43)}` }), 'a forged cookie');
  assertForgotten(await forget(app, { ...WRITE, cookie }), 'unlocked');
  assert.deepEqual(lockState(db), before, 'no session ended or moved, no throttle reset');
  const posts = await app.inject({ url: '/api/posts', headers: { ...WRITE, cookie } });
  assert.equal(posts.statusCode, 200, 'the session it was sent with still opens the library');
});

test('another website cannot ask for it: the Host, CSRF and Origin checks refuse it as they refuse a login', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  for (const locked of [false, true]) {
    if (locked) await lockLibrary(db);
    const refusals: [Record<string, string>, string][] = [
      [{ host: '127.0.0.1:4317' }, 'Missing x-requested-by header'],
      [{ ...WRITE, origin: 'http://evil.example' }, 'Origin not allowed'],
      [{ ...WRITE, 'sec-fetch-site': 'cross-site' }, 'Cross-site request'],
      [{ ...WRITE, host: 'evil.example:4317' }, 'Unexpected Host header'],
    ];
    for (const [headers, error] of refusals) {
      const res = await forget(app, headers);
      assert.equal(res.statusCode, 403, `${error}, the lock ${locked ? 'on' : 'off'}`);
      assert.deepEqual(res.json(), { error, code: 'FORBIDDEN' });
      assert.equal(res.headers['clear-site-data'], undefined, error);
    }
    assertForgotten(await forget(app, { ...WRITE, origin: 'http://localhost:5173' }), 'from our own origin');
  }
});
