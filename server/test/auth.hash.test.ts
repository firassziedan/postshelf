import assert from 'node:assert/strict';
import { argon2, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { hashPassword, needsRehash, verifyPassword } from '../src/auth/hash.ts';
import { b64, phcWith } from './helpers.ts';

// Password hashing (A3, A4). The service tests are in auth.test.ts.

const PASSWORD = 'correct horse battery staple';
const OTHER = 'violet harbor at dusk';

test('hashPassword writes an Argon2id PHC string with RFC 9106 parameters and a 16-byte salt', async () => {
  const phc = await hashPassword(PASSWORD);
  const match = /^\$argon2id\$v=19\$m=65536,t=3,p=4\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/.exec(phc);
  assert.ok(match, phc);
  const salt = Buffer.from(match[1], 'base64');
  assert.equal(salt.length, 16);
  const key = await new Promise<Buffer>((resolve, reject) =>
    argon2(
      'argon2id',
      { message: Buffer.from(PASSWORD), nonce: salt, memory: 65536, passes: 3, parallelism: 4, tagLength: 32 },
      (err, derived) => (err ? reject(err) : resolve(derived)),
    ),
  );
  assert.equal(match[2], b64(key), 'the hash is Argon2id of the password with that salt');
});

test('verifyPassword is true for the password and false for any other', async () => {
  const phc = await hashPassword(PASSWORD);
  assert.equal(await verifyPassword(PASSWORD, phc), true);
  for (const other of ['', 'correct horse battery stapl', 'Correct horse battery staple', `${PASSWORD} `])
    assert.equal(await verifyPassword(other, phc), false, JSON.stringify(other));
});

test('every hash has its own salt', async () => {
  const [a, b] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
  assert.notEqual(a.split('$')[4], b.split('$')[4]);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword(PASSWORD, a), true);
  assert.equal(await verifyPassword(PASSWORD, b), true);
});

test('NFKC: a password typed with presentation forms, decomposed or full-width letters matches its plain form', async () => {
  const pairs = [
    ['ﷲ نور السماوات والأرض', 'الله نور السماوات والأرض'],
    ['ﻛﻠﻤﺔ ﺳﺮ ﻃﻮﻳﻠﺔ ﺟﺪﺍ', 'كلمة سر طويلة جدا'],
    ['والأرض كلمة سر طويلة', 'والأرض كلمة سر طويلة'],
    ['ｖｉｏｌｅｔ ｈａｒｂｏｒ ａｔ ｄｕｓｋ', OTHER],
  ];
  for (const [typed, plain] of pairs) {
    assert.notEqual(typed, plain);
    assert.equal(await verifyPassword(plain, await hashPassword(typed)), true, typed);
    assert.equal(await verifyPassword(typed, await hashPassword(plain)), true, plain);
  }
});

test('a malformed or out-of-bounds PHC string verifies false without throwing', async () => {
  const good = await hashPassword(PASSWORD);
  const [, , , , salt, hash] = good.split('$');
  const phc = (params: string, s = salt, h = hash, head = '$argon2id$v=19') => `${head}$${params}$${s}$${h}`;
  const bad = [
    '',
    'not a hash',
    good.replace('$argon2id$', '$argon2i$'),
    good.replace('$v=19$', '$v=16$'),
    good.slice(0, -1),
    `${good}\n`,
    `${good}$`,
    `${good}=`,
    good.replace(`$${salt}$`, () => '$$'),
    phc('m=65536,t=3,p=4', '!!!!!!!!!!!!!!!!!!!!!!'),
    phc('m=65536,t=3,p=4', b64(randomBytes(4))),
    phc('m=65536,t=3,p=4', salt, b64(randomBytes(3))),
    phc('m=1048577,t=3,p=4'),
    phc('m=4294967296,t=3,p=4'),
    phc('m=99999999999999999999,t=3,p=4'),
    phc('m=65536,t=11,p=4'),
    phc('m=65536,t=0,p=4'),
    phc('m=65536,t=3,p=17'),
    phc('m=65536,t=3,p=0'),
    phc('m=16,t=3,p=4'),
    phc('m=065536,t=3,p=4'),
    phc('t=3,m=65536,p=4'),
    phc('m=65536,t=3,p=4,keyid=x'),
  ];
  for (const phcString of bad) assert.equal(await verifyPassword(PASSWORD, phcString), false, phcString);
  assert.equal(await verifyPassword(PASSWORD, undefined as unknown as string), false, 'no string at all');
  assert.equal(await verifyPassword(undefined as unknown as string, good), false, 'no password at all');
});

test('each bound refuses a real hash that breaks only it, and the limits themselves are in', async () => {
  // Cheap memory, so each of these would verify true if its bound were missing.
  const outside = [
    { m: 256, t: 11, p: 4 },
    { m: 256, t: 1, p: 17 },
    { m: 256, t: 1, p: 4, tagLength: 15 },
    { m: 256, t: 1, p: 4, tagLength: 65 },
  ];
  for (const params of outside)
    assert.equal(await verifyPassword(PASSWORD, await phcWith(PASSWORD, params)), false, JSON.stringify(params));
  const atTheLimits = [
    { m: 128, t: 10, p: 16 },
    { m: 256, t: 1, p: 4, tagLength: 16 },
    { m: 256, t: 1, p: 4, tagLength: 64 },
  ];
  for (const params of atTheLimits)
    assert.equal(await verifyPassword(PASSWORD, await phcWith(PASSWORD, params)), true, JSON.stringify(params));

  // Over 1 GiB is refused before Argon2 runs: running it would take most of a second, and allocate the GiB.
  const [, , , , salt, hash] = (await hashPassword(PASSWORD)).split('$');
  const started = performance.now();
  assert.equal(await verifyPassword(PASSWORD, `$argon2id$v=19$m=1048577,t=3,p=4$${salt}$${hash}`), false);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 100, `answered in ${elapsed.toFixed(1)} ms, so Argon2 did not run`);
});

test('needsRehash is true for any parameters but the current ones', async () => {
  assert.equal(needsRehash(await hashPassword(PASSWORD)), false);
  assert.equal(needsRehash(await phcWith(PASSWORD, { m: 65536, t: 2, p: 4 })), true);
  assert.equal(needsRehash(await phcWith(PASSWORD, { m: 19456, t: 2, p: 1 })), true);
  assert.equal(needsRehash('not a hash'), true);
});
