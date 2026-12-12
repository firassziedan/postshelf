import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { acceptsGzip, isJsonType, MIN_COMPRESS_BYTES, withAcceptEncoding } from '../src/http/compress.ts';
import { RESPONSE_HEADERS } from '../src/http/security.ts';
import { seedBulk, seedLibrary } from './helpers.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { lanApp, ON_MAC, request } from './support/lan.ts';
import type { Req } from './support/lan.ts';

// gzip for the JSON API's larger answers to a phone (server/src/http/compress.ts): never to this computer, never for a
// stream, a small answer or an error, and with every header the security and lock hooks set left as it was.

const GZIP = { 'accept-encoding': 'gzip, deflate, br' };
const IDS = '/api/posts/ids?view=all';
/** A JSON answer well over the threshold, from a route each test adds to its app. */
const BIG = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, caption: `كابشن ${i} caption` })) };

/** An app with phone access on, a library big enough that its id list is over the threshold, and test-only routes. */
async function phoneApp(t: TestContext) {
  const ctx = await lanApp(t);
  seedBulk(ctx.db, 400);
  ctx.app.get('/api/test/big', async () => BIG);
  const bigError = { error: 'x'.repeat(2000), code: 'BAD' };
  ctx.app.get('/api/test/big-error', async (_req, reply) => reply.code(422).send(bigError));
  ctx.app.get('/api/test/varies', async (_req, reply) => reply.header('vary', 'Origin').send(BIG));
  return ctx;
}

/** Every header the security and lock hooks decide, as a request got them. */
const privacyHeaders = (headers: Record<string, unknown>) => ({
  ...Object.fromEntries(Object.keys(RESPONSE_HEADERS).map((name) => [name, headers[name]])),
  'cache-control': headers['cache-control'],
});

test('a gzip offer is read entry by entry, and a quality of 0 or one that cannot be read refuses it', () => {
  const offers = ['gzip', 'GZIP', 'gzip, deflate, br', 'br;q=1.0, gzip;q=0.8', 'x-gzip', '*', 'br, *;q=0.1', 'gzip;q=1'];
  for (const header of offers) assert.equal(acceptsGzip(header), true, header);
  const refusals = [undefined, '', 'br', 'identity', 'deflate, br', 'gzip;q=0', 'gzip; q=0.000', '*;q=0', 'gzip;q=2'];
  for (const header of [...refusals, 'gzip;q=abc']) assert.equal(acceptsGzip(header), false, String(header));
  // An explicit gzip entry wins over `*`, either way.
  assert.equal(acceptsGzip('gzip;q=0, *'), false);
  assert.equal(acceptsGzip('*;q=0, gzip'), true);
  assert.equal(acceptsGzip(['br', 'gzip']), true, 'the header sent twice');
});

test('JSON is application/json or a +json type, with any parameters', () => {
  const json = ['application/json', 'application/json; charset=utf-8', 'Application/JSON', 'application/problem+json'];
  for (const type of json) assert.equal(isJsonType(type), true, type);
  for (const type of [undefined, 'text/html; charset=utf-8', 'image/jpeg', 'application/javascript', 'text/json+x'])
    assert.equal(isJsonType(type), false, String(type));
});

test('vary gets accept-encoding added to what it already names, never twice', () => {
  assert.equal(withAcceptEncoding(undefined), 'accept-encoding');
  assert.equal(withAcceptEncoding('Origin'), 'Origin, accept-encoding');
  assert.equal(withAcceptEncoding(['Origin', 'Cookie']), 'Origin, Cookie, accept-encoding');
  assert.equal(withAcceptEncoding('Accept-Encoding'), 'Accept-Encoding');
  assert.equal(withAcceptEncoding('*'), '*');
});

test('a list snapshot asked for by a phone that offers gzip comes gzipped, and gunzips to the same JSON', async (t) => {
  const { app } = await phoneApp(t);
  const plain = await request(app, { url: IDS });
  assert.equal(plain.statusCode, 200);
  assert.ok(plain.rawPayload.length >= MIN_COMPRESS_BYTES, `the id list is ${plain.rawPayload.length} bytes`);
  const zipped = await request(app, { url: IDS, headers: GZIP });
  assert.equal(zipped.statusCode, 200);
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.equal(zipped.headers.vary, 'accept-encoding');
  assert.match(String(zipped.headers['content-type']), /^application\/json/);
  assert.equal(Number(zipped.headers['content-length']), zipped.rawPayload.length);
  assert.ok(zipped.rawPayload.length < plain.rawPayload.length);
  assert.deepEqual(JSON.parse(gunzipSync(zipped.rawPayload).toString('utf8')), plain.json());
  // Arabic text survives the round trip byte for byte.
  const big = await request(app, { url: '/api/test/big', headers: GZIP });
  assert.equal(big.headers['content-encoding'], 'gzip');
  assert.deepEqual(JSON.parse(gunzipSync(big.rawPayload).toString('utf8')), BIG);
  // The framing and cache headers are the ones the plain answer has: a phone stores nothing (A12d).
  assert.deepEqual(privacyHeaders(zipped.headers), privacyHeaders(plain.headers));
  assert.equal(zipped.headers['cache-control'], 'no-store');
  assert.equal(zipped.headers['x-frame-options'], 'DENY');
});

test('without a gzip offer the same answer goes plain, and still says it varies by accept-encoding', async (t) => {
  const { app } = await phoneApp(t);
  const expected = (await request(app, { url: '/api/test/big' })).json();
  const noGzip: Record<string, string>[] = [{}, ...['br', 'gzip;q=0', 'identity'].map((v) => ({ 'accept-encoding': v }))];
  for (const headers of noGzip) {
    const res = await request(app, { url: '/api/test/big', headers });
    const what = JSON.stringify(headers);
    assert.equal(res.statusCode, 200, what);
    assert.equal(res.headers['content-encoding'], undefined, what);
    assert.equal(res.headers.vary, 'accept-encoding', what);
    assert.deepEqual(res.json(), expected, what);
    assert.equal(res.headers['cache-control'], 'no-store', what);
  }
  // A vary the route set itself is kept, with accept-encoding added.
  const varies = await request(app, { url: '/api/test/varies', headers: GZIP });
  assert.equal(varies.headers['content-encoding'], 'gzip');
  assert.equal(varies.headers.vary, 'Origin, accept-encoding');
});

test('this computer gets every answer plain and its headers exactly as before, gzip offered or not', async (t) => {
  const { app } = await phoneApp(t);
  const onMac = (url: string, headers: Record<string, string> = {}) => request(app, { url, ...ON_MAC, headers });
  for (const url of [IDS, '/api/test/big']) {
    const res = await onMac(url, GZIP);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['content-encoding'], undefined, url);
    assert.equal(res.headers.vary, undefined, url);
    assert.ok(res.rawPayload.length >= MIN_COMPRESS_BYTES, url);
    assert.deepEqual(privacyHeaders(res.headers), privacyHeaders((await onMac(url)).headers), url);
    assert.equal(res.headers['cache-control'], undefined, 'a page at a loopback name may store it (A12d)');
  }
  // Through the dev server's proxy for a phone, it is the phone's request: gzipped.
  const viaProxy: Omit<Req, 'url'> = { ...ON_MAC, headers: { ...GZIP, 'x-forwarded-for': '192.168.1.50' } };
  assert.equal((await request(app, { url: IDS, ...viaProxy })).headers['content-encoding'], 'gzip');
});

test('a small answer, an error, a HEAD and a stream go plain to a phone that offers gzip', async (t) => {
  const { app, db, config } = await phoneApp(t);
  const plain = async (req: Req, status: number) => {
    const res = await request(app, { ...req, headers: GZIP });
    assert.equal(res.statusCode, status, req.url);
    assert.equal(res.headers['content-encoding'], undefined, req.url);
    assert.equal(res.headers.vary, undefined, req.url);
    return res;
  };
  assert.deepEqual((await plain({ url: '/api/health' }, 200)).json(), { ok: true });
  const error = await plain({ url: '/api/test/big-error' }, 422);
  assert.ok(error.rawPayload.length >= MIN_COMPRESS_BYTES);
  assert.equal(error.json().code, 'BAD');
  assert.equal((await plain({ url: '/api/posts/99999999' }, 404)).json().code, 'NOT_FOUND');
  const head = await plain({ method: 'HEAD', url: IDS }, 200);
  assert.equal(head.rawPayload.length, 0);
  // A thumbnail is a stream from disk: sent as it is, its own cache rule unchanged.
  mkdirSync(config.thumbsDir, { recursive: true });
  writeFileSync(join(config.thumbsDir, 'P1.jpg'), JPEG_BYTES);
  const thumb = await plain({ url: `/api/posts/${seedLibrary(db).p1}/thumb?v=1` }, 200);
  assert.deepEqual(thumb.rawPayload, JPEG_BYTES);
  assert.equal(thumb.headers['cache-control'], 'no-store');
});
