import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { MAX_PASSKEYS } from '../../shared/passkey.ts';
import { clearPasswordLock } from '../src/auth/service.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { fromB64url, passkeyOrigins, verifyAssertion, verifyRegistration } from '../src/auth/webauthn.ts';
import { SESSION_COOKIE } from '../src/http/authGuard.ts';
import { buildTestApp, LOCK_PASSWORD, lockLibrary } from './helpers.ts';
import { FLAGS, softAuthenticator } from './support/softAuthenticator.ts';

// Passkeys (shared/passkey.ts): adding one with the password, opening the lock with it, and every way a ceremony is
// refused. The authenticator is a software one, with a real P-256 key.

const ORIGINS = ['http://localhost:4317', 'http://localhost:5173'];
const BAD_PASSKEY = { error: "That passkey didn't work. Try again, or use the password.", code: 'BAD_PASSKEY' };

function client(app: FastifyInstance, remoteAddress = '127.0.0.1') {
  const headers = (cookie?: string) => ({ host: '127.0.0.1:4317', 'x-requested-by': 'postshelf', ...(cookie ? { cookie } : {}) });
  return {
    get: (url: string, cookie?: string) => app.inject({ url, headers: headers(cookie), remoteAddress }),
    post: (url: string, payload?: object, cookie?: string) =>
      app.inject({ method: 'POST', url, payload, headers: headers(cookie), remoteAddress }),
    del: (url: string, cookie?: string) => app.inject({ method: 'DELETE', url, headers: headers(cookie), remoteAddress }),
  };
}

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const token = new RegExp(`^${SESSION_COOKIE}=([A-Za-z0-9_-]{43});`).exec(String(res.headers['set-cookie']))?.[1];
  return token === undefined ? assert.fail('no session cookie') : `${SESSION_COOKIE}=${token}`;
};

/** A locked library with one passkey added through the routes: the app, its authenticator, and the session used. */
async function withPasskey(t: { after(fn: () => unknown): void }) {
  const built = await buildTestApp();
  t.after(() => built.app.close());
  const { cookie } = await lockLibrary(built.db);
  const http = client(built.app);
  const key = softAuthenticator();
  const options = await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie);
  assert.equal(options.statusCode, 200, options.body);
  const added = await http.post('/api/auth/passkey/register', key.create(options.json().challenge), cookie);
  assert.equal(added.statusCode, 201, added.body);
  return { ...built, http, key, cookie };
}

test('migration v4 adds auth_passkeys', () => {
  const db = openDatabase(':memory:');
  assert.equal(migrate(db, undefined, MIGRATIONS.slice(0, 3)), 3);
  assert.equal(migrate(db, undefined, MIGRATIONS.slice(0, 4)), 4);
  const columns = (db.prepare('PRAGMA table_info(auth_passkeys)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(columns, ['id', 'name', 'public_key', 'algorithm', 'sign_count', 'transports', 'created_at', 'last_used_at']);
});

test('passkey origins are the allowed ones at localhost only', () => {
  assert.deepEqual(passkeyOrigins(['http://127.0.0.1:4317', 'http://localhost:4317', 'http://localhost:5173']), [
    'http://localhost:4317',
    'http://localhost:5173',
  ]);
});

test('base64url is read strictly', () => {
  assert.deepEqual(fromB64url('AQID'), Buffer.from([1, 2, 3]));
  assert.equal(fromB64url('AQID='), null);
  assert.equal(fromB64url('AQ+D'), null);
  assert.equal(fromB64url(42), null);
});

test('a passkey is added with the password, listed, and opens the lock', async (t) => {
  const { http, key, cookie } = await withPasskey(t);

  const list = await http.get('/api/auth/passkeys', cookie);
  assert.equal(list.statusCode, 200);
  const [passkey] = list.json().passkeys;
  assert.equal(passkey.id, key.id);
  assert.equal(passkey.name, 'Test passkey');
  assert.equal(passkey.lastUsedAt, null);

  // A locked-out browser on this computer is told there is a passkey.
  assert.deepEqual((await http.get('/api/auth/status')).json(), { enabled: true, unlocked: false, passkeys: true });

  const options = await http.post('/api/auth/passkey/login/options');
  assert.equal(options.statusCode, 200);
  const { challenge, rpId, allowCredentials } = options.json();
  assert.equal(rpId, 'localhost');
  assert.deepEqual(allowCredentials, [{ id: key.id, transports: ['internal', 'hybrid'] }]);

  const login = await http.post('/api/auth/passkey/login', key.get(challenge));
  assert.equal(login.statusCode, 204, login.body);
  assert.equal(login.headers['clear-site-data'], '"cache"');
  const session = cookieOf(login);
  assert.equal((await http.get('/api/auth/status', session)).json().unlocked, true);
  assert.notEqual((await http.get('/api/auth/passkeys', session)).json().passkeys[0].lastUsedAt, null);
});

test('a sign-in is refused for a used, unknown or foreign challenge, a wrong origin, no Touch ID, or another key', async (t) => {
  const { http, key } = await withPasskey(t);
  const challenge = async () => (await http.post('/api/auth/passkey/login/options')).json().challenge as string;

  const once = await challenge();
  assert.equal((await http.post('/api/auth/passkey/login', key.get(once))).statusCode, 204);
  // Replayed: the challenge counted once.
  const replay = await http.post('/api/auth/passkey/login', key.get(once));
  assert.equal(replay.statusCode, 401);
  assert.deepEqual(replay.json(), BAD_PASSKEY);

  assert.equal((await http.post('/api/auth/passkey/login', key.get('AAAA'))).statusCode, 401);
  assert.equal(
    (await http.post('/api/auth/passkey/login', key.get(await challenge(), { origin: 'http://127.0.0.1:4317' }))).statusCode,
    401,
  );
  assert.equal(
    (await http.post('/api/auth/passkey/login', key.get(await challenge(), { origin: 'http://evil.localhost:4317' }))).statusCode,
    401,
  );
  assert.equal((await http.post('/api/auth/passkey/login', key.get(await challenge(), { flags: FLAGS.UP }))).statusCode, 401);

  const stranger = softAuthenticator();
  const forged = { ...stranger.get(await challenge()), id: key.id };
  assert.equal((await http.post('/api/auth/passkey/login', forged)).statusCode, 401);
  assert.equal((await http.post('/api/auth/passkey/login', stranger.get(await challenge()))).statusCode, 401);
});

test('a signature counter that goes back is refused', async (t) => {
  const { http, key } = await withPasskey(t);
  const challenge = async () => (await http.post('/api/auth/passkey/login/options')).json().challenge as string;
  assert.equal((await http.post('/api/auth/passkey/login', key.get(await challenge(), { count: 5 }))).statusCode, 204);
  assert.equal((await http.post('/api/auth/passkey/login', key.get(await challenge(), { count: 5 }))).statusCode, 401);
  assert.equal((await http.post('/api/auth/passkey/login', key.get(await challenge(), { count: 6 }))).statusCode, 204);
});

test('adding a passkey needs a session, the right password, and a challenge that session asked for', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const http = client(app);

  // Lock off: there is nothing for a passkey to open.
  assert.equal((await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD })).statusCode, 409);
  assert.equal((await http.post('/api/auth/passkey/login/options')).statusCode, 409);

  const { cookie } = await lockLibrary(db);
  const { cookie: other } = await lockLibrary(db);
  assert.equal((await http.post('/api/auth/passkey/login/options')).json().code, 'NO_PASSKEYS');
  assert.equal((await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD })).statusCode, 401);
  const wrong = await http.post('/api/auth/passkey/register/options', { currentPassword: 'not it at all' }, cookie);
  assert.equal(wrong.json().code, 'BAD_PASSWORD');

  const key = softAuthenticator();
  const { challenge } = (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie)).json();
  // Another session cannot use this one's challenge (and it is spent by the try).
  assert.deepEqual((await http.post('/api/auth/passkey/register', key.create(challenge), other)).json(), BAD_PASSKEY);
  assert.equal((await http.post('/api/auth/passkey/register', key.create(challenge), cookie)).statusCode, 401);

  const fresh = async () =>
    (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie)).json().challenge as string;
  assert.equal((await http.post('/api/auth/passkey/register', key.create(await fresh(), { flags: FLAGS.UP | FLAGS.AT }), cookie)).statusCode, 401);
  assert.equal((await http.post('/api/auth/passkey/register', key.create(await fresh(), { origin: 'http://127.0.0.1:4317' }), cookie)).statusCode, 401);
  // A key other than the one the authenticator attested.
  const swapped = { ...key.create(await fresh()), publicKey: softAuthenticator().publicKey };
  assert.equal((await http.post('/api/auth/passkey/register', swapped, cookie)).statusCode, 401);
  assert.equal((await http.post('/api/auth/passkey/register', key.create(await fresh()), cookie)).statusCode, 201);
  // The same passkey twice is refused.
  assert.equal((await http.post('/api/auth/passkey/register', key.create(await fresh()), cookie)).statusCode, 401);
});

test('the network gets no passkey routes and is not told of passkeys', async (t) => {
  const { app, key } = await withPasskey(t);
  const phone = client(app, '192.168.1.20');
  const res = await phone.post('/api/auth/passkey/login/options');
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().code, 'ONLY_ON_THIS_MAC');
  assert.equal((await phone.post('/api/auth/passkey/login', key.get('AAAA'))).statusCode, 403);
  assert.deepEqual((await phone.get('/api/auth/status')).json(), { enabled: true, unlocked: false });
});

test('a passkey can be removed; turning the lock off or a password reset removes them all', async (t) => {
  const { http, key, cookie, db, auth } = await withPasskey(t);
  assert.equal((await http.del(`/api/auth/passkeys/${key.id}`, cookie)).statusCode, 204);
  assert.equal((await http.del(`/api/auth/passkeys/${key.id}`, cookie)).statusCode, 404);
  assert.deepEqual((await http.get('/api/auth/passkeys', cookie)).json().passkeys, []);
  assert.equal((await http.get('/api/auth/status')).json().passkeys, undefined);

  const add = async () => {
    const { challenge } = (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie)).json();
    assert.equal((await http.post('/api/auth/passkey/register', softAuthenticator().create(challenge), cookie)).statusCode, 201);
  };
  await add();
  assert.equal((await http.post('/api/auth/disable', { currentPassword: LOCK_PASSWORD }, cookie)).statusCode, 204);
  assert.equal(auth.hasPasskeys(), false);
  assert.equal((db.prepare('SELECT count(*) AS n FROM auth_passkeys').get() as { n: number }).n, 0);

  const { cookie: again } = await lockLibrary(db);
  const { challenge } = (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, again)).json();
  assert.equal((await http.post('/api/auth/passkey/register', softAuthenticator().create(challenge), again)).statusCode, 201);
  clearPasswordLock(db);
  assert.equal((db.prepare('SELECT count(*) AS n FROM auth_passkeys').get() as { n: number }).n, 0);
});

test('no passkey is added past the limit, whether asked for before or after it was reached', async (t) => {
  const { http, cookie, db } = await withPasskey(t);
  const options = () => http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie);
  // A challenge asked for while there was still room, used once there is none.
  const { challenge } = (await options()).json();
  const insert = db.prepare(
    `INSERT INTO auth_passkeys (id, name, public_key, algorithm, sign_count, transports, created_at)
     VALUES (?, 'k', x'00', -7, 0, '[]', 0)`,
  );
  for (let n = 1; n < MAX_PASSKEYS; n++) insert.run(`filler-${n}`);
  const full = { error: 'There are already 20 passkeys. Remove one first.', code: 'TOO_MANY_PASSKEYS' };
  const late = await http.post('/api/auth/passkey/register', softAuthenticator().create(challenge), cookie);
  assert.equal(late.statusCode, 409);
  assert.deepEqual(late.json(), full);
  const asked = await options();
  assert.equal(asked.statusCode, 409);
  assert.deepEqual(asked.json(), full);
  assert.equal((db.prepare('SELECT count(*) AS n FROM auth_passkeys').get() as { n: number }).n, MAX_PASSKEYS);
});

test('the checks fail closed on malformed input', () => {
  const expected = { challenge: 'AAAA', origins: ORIGINS };
  const key = softAuthenticator();
  const good = key.create('AAAA');
  assert.equal(verifyRegistration(good, expected).ok, true);
  assert.equal(verifyRegistration({ ...good, authenticatorData: '' }, expected).ok, false);
  assert.equal(verifyRegistration({ ...good, clientDataJSON: Buffer.from('nope').toString('base64url') }, expected).ok, false);
  assert.equal(verifyRegistration({ ...good, publicKeyAlgorithm: -8 }, expected).ok, false);
  assert.equal(verifyRegistration({ ...good, publicKey: 'AAAA' }, expected).ok, false);
  const stored = { publicKey: Buffer.from(key.publicKey, 'base64url'), algorithm: -7, signCount: 0 };
  const assertion = key.get('AAAA');
  assert.equal(verifyAssertion(assertion, stored, expected).ok, true);
  assert.equal(verifyAssertion({ ...assertion, signature: '' }, stored, expected).ok, false);
  assert.equal(verifyAssertion({ ...assertion, signature: 'AAAA' }, stored, expected).ok, false);
  assert.equal(verifyAssertion(softAuthenticator({ rpId: 'example.com' }).get('AAAA'), stored, expected).ok, false);
});

test('a new password removes every passkey', async (t) => {
  const { http, cookie, auth } = await withPasskey(t);
  const changed = await http.post('/api/auth/change', { currentPassword: LOCK_PASSWORD, newPassword: 'a quiet lighthouse keeper' }, cookie);
  assert.equal(changed.statusCode, 204, changed.body);
  assert.equal(auth.hasPasskeys(), false);
});

test('asking for many sign-in challenges never drops a new passkey\'s', async (t) => {
  const { app, db } = await buildTestApp();
  t.after(() => app.close());
  const http = client(app);
  const { cookie } = await lockLibrary(db);
  const key = softAuthenticator();
  const { challenge } = (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie)).json();
  // Sign-in options need a passkey to exist: one is added first, while the other ceremony waits.
  const seed = softAuthenticator();
  const { challenge: second } = (await http.post('/api/auth/passkey/register/options', { currentPassword: LOCK_PASSWORD }, cookie)).json();
  assert.equal((await http.post('/api/auth/passkey/register', seed.create(second), cookie)).statusCode, 201);
  for (let i = 0; i < 40; i++) assert.equal((await http.post('/api/auth/passkey/login/options')).statusCode, 200);
  assert.equal((await http.post('/api/auth/passkey/register', key.create(challenge), cookie)).statusCode, 201);
});
