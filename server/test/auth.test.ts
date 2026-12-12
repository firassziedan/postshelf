import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { DEFAULT_LOCK_AFTER, LOCK_AFTER } from '../../shared/auth.ts';
import type { LockAfter } from '../../shared/auth.ts';
import { verifyPassword } from '../src/auth/hash.ts';
import { createAuthService } from '../src/auth/service.ts';
import type { NewSession } from '../src/auth/service.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { createTestDb, phcWith, seedLibrary } from './helpers.ts';

// The migration and the auth service. Hashing is tested in auth.hash.test.ts.

const PASSWORD = 'correct horse battery staple';
const OTHER = 'violet harbor at dusk';
const WRONG = 'not the password at all';
const BAD_PASSWORD = { ok: false, code: 'BAD_PASSWORD' };
const START = Date.UTC(2026, 9, 26, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const setting = (db: Database, key: string) =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const sessionRows = (db: Database) =>
  db
    .prepare('SELECT * FROM auth_sessions ORDER BY created_at')
    .all()
    .map((row) => ({ ...row }));

function newSession(result: NewSession | { ok: false }): NewSession {
  if (!result.ok) assert.fail(`expected a new session, got ${JSON.stringify(result)}`);
  return result;
}

/** An auth service over `db` with a clock that moves only when the test says, and a log of ended sessions. */
function setup(db: Database = createTestDb(), fileVault?: () => Promise<'on' | 'off' | 'unknown'>) {
  let now = START;
  const clock = { now: () => now };
  const svc = createAuthService({ db, clock, fileVault });
  const ended: ('all' | string[])[] = [];
  svc.onSessionsEnded((e) => ended.push(e));
  const advance = (ms: number) => {
    now += ms;
  };
  return { db, svc, clock, ended, advance, now: () => now };
}

// ---- Migration v3 ----

test('migration v3 adds auth_sessions and keeps every v2 value', () => {
  const db = openDatabase(':memory:');
  assert.equal(migrate(db, undefined, MIGRATIONS.slice(0, 2)), 2);
  seedLibrary(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('bridge.token', 'kept'), ('downloads.minFreeGb', '5')").run();
  db.prepare("UPDATE ig_sync SET enabled = 1, cursor = 'abc' WHERE id = 1").run();
  const tables = ['posts', 'post_hashtags', 'labels', 'post_labels', 'folders', 'folder_posts', 'settings', 'ig_sync'];
  const dump = () =>
    tables.map((table) =>
      db
        .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
        .all()
        .map((row) => ({ ...row })),
    );
  const before = dump();

  let upgrades = 0;
  assert.equal(
    migrate(db, () => upgrades++, MIGRATIONS.slice(0, 3)),
    3,
  );
  assert.equal(upgrades, 1);
  assert.deepEqual(dump(), before, 'every row of every v2 table is unchanged');
  const columns = db
    .prepare('PRAGMA table_info(auth_sessions)')
    .all()
    .map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk }));
  assert.deepEqual(columns, [
    { name: 'token_hash', type: 'TEXT', notnull: 1, pk: 1 },
    { name: 'created_at', type: 'INTEGER', notnull: 1, pk: 0 },
    { name: 'last_active_at', type: 'INTEGER', notnull: 1, pk: 0 },
    { name: 'expires_at', type: 'INTEGER', notnull: 1, pk: 0 },
  ]);
  assert.deepEqual(sessionRows(db), []);
});

// ---- The service: enabling, sessions, expiry (A2, A6, A7) ----

test('enable stores an Argon2id hash and returns a token that authenticates; only its SHA-256 is stored', async () => {
  const { db, svc, ended } = setup();
  assert.equal(svc.isEnabled(), false);
  assert.deepEqual(await svc.enable('too short'), {
    ok: false,
    code: 'WEAK_PASSWORD',
    reason: 'TOO_SHORT',
    message: 'Use at least 15 characters. A short phrase is easiest to remember.',
  });
  assert.equal(svc.isEnabled(), false);
  assert.deepEqual(ended, [], 'a refused enable ends nothing');
  const stale = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO auth_sessions VALUES (?, ?, ?, ?)').run(sha256(stale), START, START, START + 12 * HOUR);

  const session = newSession(await svc.enable(PASSWORD));
  assert.deepEqual(ended, ['all'], 'event streams opened while the lock was off end: they have no session');
  assert.equal(svc.authenticate(stale), null, 'a row left from before does not open the newly locked dashboard');
  assert.equal(session.lockAfter, DEFAULT_LOCK_AFTER);
  assert.match(session.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(svc.isEnabled(), true);
  const stored = setting(db, 'auth.passwordHash') as string;
  assert.match(stored, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verifyPassword(PASSWORD, stored), true);

  assert.deepEqual(svc.authenticate(session.token), { tokenHash: sha256(session.token) });
  assert.deepEqual(sessionRows(db), [
    {
      token_hash: sha256(session.token),
      created_at: START,
      last_active_at: START,
      expires_at: START + LOCK_AFTER['30m'].absoluteMs,
    },
  ]);
  assert.deepEqual(await svc.enable(OTHER), { ok: false, code: 'ALREADY_ENABLED' });
  assert.deepEqual(ended, ['all']);
});

test('a forged, malformed or deleted token does not authenticate; a malformed one is refused before any read', async () => {
  const { db, svc } = setup();
  const { token } = newSession(await svc.enable(PASSWORD));
  assert.equal(svc.authenticate(randomBytes(32).toString('base64url')), null, 'forged');
  const malformed = [null, '', token.slice(0, 42), `${token}A`, `${token}=`, `!${token.slice(1)}`, ` ${token.slice(1)}`];
  for (const bad of malformed) assert.equal(svc.authenticate(bad), null, String(bad));

  const { tokenHash } = svc.authenticate(token) ?? assert.fail('the session is live');
  svc.logout(tokenHash);
  assert.equal(svc.authenticate(token), null, 'deleted');

  db.close();
  for (const bad of malformed) assert.equal(svc.authenticate(bad), null, String(bad));
  assert.throws(() => svc.authenticate(token), /not open/, 'a well-formed token does read the (now closed) database');
});

test('a session ends once idle for exactly the limit, for each lock-after option', async () => {
  for (const lockAfter of Object.keys(LOCK_AFTER) as LockAfter[]) {
    const { db, svc, advance } = setup();
    newSession(await svc.enable(PASSWORD));
    const { token } = newSession(await svc.setLockAfter(PASSWORD, lockAfter));
    advance(LOCK_AFTER[lockAfter].idleMs - 1);
    assert.ok(svc.authenticate(token), `${lockAfter}: live 1 ms before the idle limit`);
    advance(1);
    assert.equal(svc.authenticate(token), null, `${lockAfter}: dead at the idle limit`);
    assert.deepEqual(sessionRows(db), [], `${lockAfter}: the dead row is deleted when met`);
  }
});

test('a session ends at its absolute limit however active it is, for each lock-after option', async () => {
  for (const lockAfter of Object.keys(LOCK_AFTER) as LockAfter[]) {
    const { svc, advance } = setup();
    newSession(await svc.enable(PASSWORD));
    const { token } = newSession(await svc.setLockAfter(PASSWORD, lockAfter));
    const { tokenHash } = svc.authenticate(token) ?? assert.fail('the session is live');
    const { idleMs, absoluteMs } = LOCK_AFTER[lockAfter];
    let elapsed = 0;
    for (const step = idleMs - 1; elapsed + step < absoluteMs - 1; elapsed += step) {
      advance(step);
      assert.ok(svc.authenticate(token), `${lockAfter}: live at ${elapsed + step} ms`);
      svc.touch(tokenHash);
    }
    advance(absoluteMs - 1 - elapsed);
    assert.ok(svc.authenticate(token), `${lockAfter}: live 1 ms before the absolute limit`);
    svc.touch(tokenHash);
    advance(1);
    assert.equal(svc.authenticate(token), null, `${lockAfter}: dead at the absolute limit, just after a touch`);
  }
});

test('touch moves the idle limit, and never revives a session that is already dead', async () => {
  const { svc, advance } = setup();
  const { token } = newSession(await svc.enable(PASSWORD));
  const { tokenHash } = svc.authenticate(token) ?? assert.fail('the session is live');
  advance(20 * MINUTE);
  svc.touch(tokenHash);
  advance(29 * MINUTE);
  assert.ok(svc.authenticate(token), '49 minutes old, 29 idle');
  advance(MINUTE);
  svc.touch(tokenHash);
  assert.equal(svc.authenticate(token), null, 'idle for 30 minutes before the touch');
});

test('after the clock goes back by the idle limit or more, a session from the later time is dead', async () => {
  const { db, svc } = setup();
  const live = newSession(await svc.enable(PASSWORD));
  const insert = (madeAt: number) => {
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO auth_sessions VALUES (?, ?, ?, ?)').run(sha256(token), madeAt, madeAt, madeAt + 12 * HOUR);
    return token;
  };
  const row = (token: string) => sessionRows(db).find((r) => r.token_hash === sha256(token));

  const touched = insert(START + DAY);
  svc.touch(sha256(touched));
  assert.equal(row(touched)?.last_active_at, START + DAY, 'touch does not bring it into the present');
  assert.equal(svc.authenticate(touched), null, 'made a day ahead of the clock');
  assert.equal(row(touched), undefined, 'the dead row is deleted when met');

  const pruned = insert(START + DAY);
  svc.pruneExpired();
  assert.equal(row(pruned), undefined, 'pruned');
  assert.ok(svc.authenticate(live.token), 'a session from the present is kept');

  const stepped = insert(START + 5_000);
  assert.ok(svc.authenticate(stepped), 'a small step back, as NTP makes, keeps the session');
});

test('pruneExpired deletes idle and past-absolute sessions and keeps live ones', async () => {
  const { db, svc, advance, now } = setup();
  newSession(await svc.enable(PASSWORD));
  advance(20 * MINUTE);
  const { token } = newSession(await svc.login(PASSWORD));
  db.prepare('INSERT INTO auth_sessions VALUES (?, ?, ?, ?)').run('past-absolute', 0, now(), now() + 15 * MINUTE);
  advance(15 * MINUTE);
  svc.pruneExpired();
  assert.deepEqual(
    sessionRows(db).map((row) => row.token_hash),
    [sha256(token)],
  );
});

test('changePassword needs the current password, revokes every session and returns a new one', async () => {
  const { db, svc, ended } = setup();
  const first = newSession(await svc.enable(PASSWORD));
  const second = newSession(await svc.login(PASSWORD));
  assert.deepEqual(await svc.changePassword(WRONG, OTHER), BAD_PASSWORD);
  assert.ok(svc.authenticate(first.token));
  assert.deepEqual(await svc.changePassword(WRONG, 'too short'), {
    ok: false,
    code: 'WEAK_PASSWORD',
    reason: 'TOO_SHORT',
    message: 'Use at least 15 characters. A short phrase is easiest to remember.',
  });
  assert.equal(setting(db, 'auth.failures'), '1', 'refused before the current password was checked: no second failure');
  assert.deepEqual(ended, ['all'], 'only the enable so far');

  const changed = newSession(await svc.changePassword(PASSWORD, OTHER));
  assert.equal(svc.authenticate(first.token), null);
  assert.equal(svc.authenticate(second.token), null);
  assert.ok(svc.authenticate(changed.token));
  assert.deepEqual(ended, ['all', 'all']);
  assert.deepEqual(await svc.login(PASSWORD), BAD_PASSWORD);
  newSession(await svc.login(OTHER));
});

test('setLockAfter needs the current password, stores the option and replaces every session', async () => {
  const { db, svc, clock, ended } = setup();
  const first = newSession(await svc.enable(PASSWORD));
  assert.deepEqual(await svc.setLockAfter(PASSWORD, '1h' as LockAfter), { ok: false, code: 'INVALID_LOCK_AFTER' });
  assert.deepEqual(await svc.setLockAfter(WRONG, '30d'), BAD_PASSWORD);
  assert.equal((await svc.status(first.token)).lockAfter, '30m');

  const changed = newSession(await svc.setLockAfter(PASSWORD, '30d'));
  assert.equal(changed.lockAfter, '30d');
  assert.equal(svc.authenticate(first.token), null);
  assert.deepEqual(ended, ['all', 'all']);
  assert.deepEqual(await svc.status(changed.token), { enabled: true, unlocked: true, lockAfter: '30d' });
  assert.equal(newSession(await svc.login(PASSWORD)).lockAfter, '30d');
  assert.equal((await createAuthService({ db, clock }).status(changed.token)).lockAfter, '30d', 'kept across a restart');
});

test('disable needs the current password and removes the hash and every session', async () => {
  const { db, svc, ended } = setup();
  const first = newSession(await svc.enable(PASSWORD));
  newSession(await svc.login(PASSWORD));
  assert.deepEqual(await svc.disable(WRONG), BAD_PASSWORD);
  assert.equal(svc.isEnabled(), true);

  assert.deepEqual(await svc.disable(PASSWORD), { ok: true });
  assert.equal(svc.isEnabled(), false);
  assert.equal(setting(db, 'auth.passwordHash'), undefined);
  assert.deepEqual(sessionRows(db), []);
  assert.deepEqual(ended, ['all', 'all']);
  assert.equal(svc.authenticate(first.token), null);

  const NOT_ENABLED = { ok: false, code: 'NOT_ENABLED' };
  assert.deepEqual(await svc.login(PASSWORD), NOT_ENABLED);
  assert.deepEqual(await svc.changePassword(PASSWORD, OTHER), NOT_ENABLED);
  assert.deepEqual(await svc.setLockAfter(PASSWORD, '8h'), NOT_ENABLED);
  assert.deepEqual(await svc.disable(PASSWORD), NOT_ENABLED);
  assert.deepEqual(await svc.status(null), { enabled: false, unlocked: true, lockAfter: '30m' });
});

test('logout ends only its own session and reports its hash; an unsubscribed listener hears nothing', async () => {
  const { svc, ended } = setup();
  const a = newSession(await svc.enable(PASSWORD));
  const b = newSession(await svc.login(PASSWORD));
  const { tokenHash } = svc.authenticate(a.token) ?? assert.fail('the session is live');
  svc.logout(tokenHash);
  assert.equal(svc.authenticate(a.token), null);
  assert.ok(svc.authenticate(b.token));
  assert.deepEqual(ended, ['all', [tokenHash]]);

  const heard: unknown[] = [];
  const off = svc.onSessionsEnded((e) => heard.push(e));
  off();
  svc.logout(sha256(b.token));
  assert.deepEqual(heard, []);
});

test('status shows the lock-after and fileVault only to an unlocked browser or with the lock off, and never counts as activity', async () => {
  let checks = 0;
  const { svc, advance } = setup(createTestDb(), async () => {
    checks++;
    return 'on';
  });
  assert.deepEqual(await svc.status(null), { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'on' });
  const { token } = newSession(await svc.enable(PASSWORD));
  checks = 0;
  const locked = { enabled: true, unlocked: false }; // a browser kept out learns nothing of the lock's settings (A11a)
  assert.deepEqual(await svc.status(null), locked);
  assert.deepEqual(await svc.status('not a token'), locked);
  assert.equal(checks, 0, 'FileVault is not even asked while locked');
  advance(29 * MINUTE);
  assert.deepEqual(await svc.status(token), { enabled: true, unlocked: true, lockAfter: '30m', fileVault: 'on' });
  advance(MINUTE);
  assert.deepEqual(await svc.status(token), locked, 'reading the status did not move the idle time');

  const failing = setup(createTestDb(), async () => {
    throw new Error('fdesetup failed');
  });
  assert.deepEqual(
    await failing.svc.status(null),
    { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'unknown' },
    'a failed check means unknown',
  );
});

test('an Arabic password set with a ligature and decomposed letters opens with the plain form', async () => {
  const { svc } = setup();
  newSession(await svc.enable('ﷲ نور السماوات والأرض'));
  newSession(await svc.login('الله نور السماوات والأرض'));
});

// ---- The throttle (A10) ----

test('the throttle: five failures run freely, then each check waits, doubling up to 15 minutes', async () => {
  const { db, svc, advance, now } = setup();
  newSession(await svc.enable(PASSWORD));
  const fourAtOnce = await Promise.all([1, 2, 3, 4].map(() => svc.login(WRONG)));
  assert.deepEqual(fourAtOnce, [BAD_PASSWORD, BAD_PASSWORD, BAD_PASSWORD, BAD_PASSWORD]);
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  const fifthAt = now();
  assert.equal(setting(db, 'auth.failures'), '5');
  assert.equal(setting(db, 'auth.lastFailureAt'), String(fifthAt));

  const wait = (retryAt: number) => ({ ok: false, code: 'TOO_MANY_ATTEMPTS', retryAt, retryAfterMs: retryAt - now() });
  assert.deepEqual(await svc.login(PASSWORD), wait(fifthAt + 30_000), 'not checked, even when right');
  advance(29_999);
  assert.deepEqual(await svc.login(WRONG), wait(fifthAt + 30_000));
  assert.equal(setting(db, 'auth.failures'), '5', 'an attempt during the wait does not count');
  advance(1);

  for (const [failures, waitMs] of [
    [6, MINUTE],
    [7, 2 * MINUTE],
    [8, 4 * MINUTE],
    [9, 8 * MINUTE],
    [10, 15 * MINUTE],
    [11, 15 * MINUTE],
  ]) {
    assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD, `failure ${failures} is checked`);
    assert.equal(setting(db, 'auth.failures'), String(failures));
    assert.deepEqual(await svc.login(PASSWORD), wait(now() + waitMs), `failure ${failures}`);
    advance(waitMs);
  }

  newSession(await svc.login(PASSWORD));
  assert.equal(setting(db, 'auth.failures') ?? '0', '0', 'a success resets the counter');
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  assert.equal(setting(db, 'auth.failures'), '2');
});

test('after the clock goes back, the wait counts from now and never passes 15 minutes', async () => {
  const { db, svc, advance, now } = setup();
  newSession(await svc.enable(PASSWORD));
  advance(365 * DAY);
  for (let i = 0; i < 5; i++) assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  advance(-365 * DAY);
  const wait = (retryAt: number) => ({ ok: false, code: 'TOO_MANY_ATTEMPTS', retryAt, retryAfterMs: retryAt - now() });
  assert.deepEqual(await svc.login(PASSWORD), wait(START + 30_000), 'thirty seconds from now, not a year');
  assert.equal(setting(db, 'auth.lastFailureAt'), String(START), 'stored, so the wait ends');
  assert.equal(setting(db, 'auth.failures'), '5', 'the attempt did not count');
  advance(30_000);
  newSession(await svc.login(PASSWORD));

  db.prepare("INSERT INTO settings (key, value) VALUES ('auth.failures', '12'), ('auth.lastFailureAt', ?)").run(
    String(START + 30_000 + 365 * DAY),
  );
  assert.deepEqual(await svc.login(PASSWORD), wait(START + 30_000 + 15 * MINUTE), 'the 15-minute ceiling');
  advance(15 * MINUTE);
  newSession(await svc.login(PASSWORD));
});

test('a password operation that throws leaves the next one free to run', async () => {
  const { svc } = setup();
  await assert.rejects(svc.enable(undefined as unknown as string));
  newSession(await svc.enable(PASSWORD));
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
});

test('one counter covers every password check, and it survives a new service on the same database', async () => {
  const { db, svc, clock } = setup();
  newSession(await svc.enable(PASSWORD));
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  assert.deepEqual(await svc.changePassword(WRONG, OTHER), BAD_PASSWORD);
  assert.deepEqual(await svc.setLockAfter(WRONG, '8h'), BAD_PASSWORD);
  assert.deepEqual(await svc.disable(WRONG), BAD_PASSWORD);
  assert.deepEqual(await svc.disable(WRONG), BAD_PASSWORD);
  assert.equal(setting(db, 'auth.failures'), '5');

  const restarted = createAuthService({ db, clock });
  const waiting = { ok: false, code: 'TOO_MANY_ATTEMPTS', retryAt: START + 30_000, retryAfterMs: 30_000 };
  assert.deepEqual(await restarted.login(PASSWORD), waiting);
  assert.deepEqual(await restarted.changePassword(PASSWORD, OTHER), waiting);
  assert.deepEqual(await restarted.setLockAfter(PASSWORD, '8h'), waiting);
  assert.deepEqual(await restarted.disable(PASSWORD), waiting);
  assert.equal(restarted.isEnabled(), true);
});

test('twenty parallel wrong guesses record exactly as many failures as checks ran', async () => {
  const { db, svc } = setup();
  newSession(await svc.enable(PASSWORD));
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => svc.login(`wrong guess number ${i}`)));
  const checked = results.filter((r) => !r.ok && r.code === 'BAD_PASSWORD').length;
  const waited = results.filter((r) => !r.ok && r.code === 'TOO_MANY_ATTEMPTS').length;
  assert.equal(checked, 5);
  assert.equal(waited, 15);
  assert.equal(setting(db, 'auth.failures'), String(checked));
});

test('a login whose hash has older parameters stores a new hash with the current ones', async () => {
  const { db, svc } = setup();
  newSession(await svc.enable(PASSWORD));
  const old = await phcWith(PASSWORD, { m: 65536, t: 2, p: 4 });
  db.prepare("UPDATE settings SET value = ? WHERE key = 'auth.passwordHash'").run(old);
  assert.deepEqual(await svc.login(WRONG), BAD_PASSWORD);
  assert.equal(setting(db, 'auth.passwordHash'), old, 'a failed login rehashes nothing');

  newSession(await svc.login(PASSWORD));
  const rehashed = setting(db, 'auth.passwordHash') as string;
  assert.match(rehashed, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verifyPassword(PASSWORD, rehashed), true);
  newSession(await svc.login(PASSWORD));
  assert.equal(setting(db, 'auth.passwordHash'), rehashed, 'a current hash is kept');
});
