import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { CdnError, cdnFetch, isAllowedCdnUrl, saveCdnFile } from '../src/instagram/cdn.ts';
import { tempDir } from './helpers.ts';

// The CDN client never reaches a real CDN here: every request goes to a server on 127.0.0.1, allowed as the test origin.

const UA = 'Mozilla/5.0 (Macintosh) Chrome/140.0 Test';

type Seen = { url: string; headers: IncomingHttpHeaders };

/** A local stand-in for the CDN, answering each request with `handle`; closed when the test ends. */
async function fakeCdn(t: TestContext, handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { origin: `http://127.0.0.1:${port}`, seen };
}

const jpeg = (res: ServerResponse, bytes: number) => {
  res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes });
  res.end(Buffer.alloc(bytes, 0xab));
};

/** Every file in `dir` (so a `.partial` left behind shows up). */
const filesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

test('the allow-list: https on a cdninstagram.com or fbcdn.net host, or exactly the test origin', () => {
  const allowed = [
    'https://scontent-fra5-1.cdninstagram.com/v/t51.2885-15/x.jpg?oe=6720A1B2',
    'https://instagram.fcai2-1.fna.fbcdn.net/o1/v/t16/f2/m86/x.mp4',
  ];
  const refused = [
    'http://scontent.cdninstagram.com/x',
    'https://cdninstagram.com.evil.net/x',
    'https://evilcdninstagram.com/x',
    'https://user@scontent.cdninstagram.com/x',
    'https://scontent.cdninstagram.com:8443/x',
    'https://127.0.0.1/x',
    'https://[::1]/x',
    'http://127.0.0.1:4419/x',
    // More of the same: the bare domain, a trailing dot, a password, an IP in another spelling, not a URL at all.
    'https://cdninstagram.com/x',
    'https://fbcdn.net/x',
    'https://scontent.cdninstagram.com./x',
    'https://:pw@scontent.cdninstagram.com/x',
    'https://0x7f.1/x',
    'ftp://scontent.cdninstagram.com/x',
    'not a url',
  ];
  for (const url of allowed) assert.equal(isAllowedCdnUrl(url, null), true, url);
  for (const url of allowed) assert.equal(isAllowedCdnUrl(url, 'http://127.0.0.1:4418'), true, `${url} with a test origin`);
  for (const url of refused) assert.equal(isAllowedCdnUrl(url, 'http://127.0.0.1:4418'), false, url);

  assert.equal(isAllowedCdnUrl('http://127.0.0.1:4418/v/x.jpg?oe=1', 'http://127.0.0.1:4418'), true, 'the test origin');
  assert.equal(isAllowedCdnUrl('http://127.0.0.1:4418/x', null), false, 'no test origin, no local CDN');
  assert.equal(isAllowedCdnUrl('http://user@127.0.0.1:4418/x', 'http://127.0.0.1:4418'), false, 'userinfo, even there');
});

test('saveCdnFile writes the file once it is complete, with the Chrome user agent and nothing else of the user', async (t) => {
  const cdn = await fakeCdn(t, (_req, res) => jpeg(res, 1000));
  const dir = join(tempDir(), 'thumbs');
  const dest = join(dir, 'ABC.jpg');
  const saved = await saveCdnFile(`${cdn.origin}/v/ABC.jpg?oe=1`, dest, {
    userAgent: UA,
    testOrigin: cdn.origin,
    maxBytes: 2000,
    expect: 'image',
  });
  assert.deepEqual(saved, { bytes: 1000, contentType: 'image/jpeg' });
  assert.equal(readFileSync(dest).length, 1000);
  assert.deepEqual(filesIn(dir), ['ABC.jpg'], 'the .partial file was renamed');
  const { headers } = cdn.seen[0];
  assert.equal(headers['user-agent'], UA);
  assert.equal(headers.referer, undefined, 'no Referer until the live spike shows one is needed');
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.range, undefined);
});

test('saveCdnFile leaves no file when the answer is a web page instead of an image', async (t) => {
  const cdn = await fakeCdn(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html>login</html>');
  });
  const dir = join(tempDir(), 'thumbs');
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/x.jpg`, join(dir, 'A.jpg'), { userAgent: null, testOrigin: cdn.origin, maxBytes: 2000, expect: 'image' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'type',
  );
  assert.deepEqual(filesIn(dir), []);
});

test('saveCdnFile leaves no file when the answer is larger than maxBytes, announced or not', async (t) => {
  const cdn = await fakeCdn(t, (req, res) => {
    if (req.url === '/announced') return jpeg(res, 3000);
    res.writeHead(200, { 'content-type': 'video/mp4' }); // chunked: the size is only known by counting
    for (let i = 0; i < 6; i++) res.write(Buffer.alloc(500, 1));
    res.end();
  });
  const dir = join(tempDir(), 'media');
  const opts = { userAgent: null, testOrigin: cdn.origin, maxBytes: 2000 };
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/announced`, join(dir, 'a.jpg'), { ...opts, expect: 'image' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'too_large',
  );
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/streamed`, join(dir, 'b.mp4'), { ...opts, expect: 'video' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'too_large',
  );
  assert.deepEqual(filesIn(dir), []);
});

test('saveCdnFile leaves no file on an error status, and says which', async (t) => {
  const cdn = await fakeCdn(t, (_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('URL signature expired');
  });
  const dir = join(tempDir(), 'thumbs');
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/x.jpg`, join(dir, 'A.jpg'), { userAgent: null, testOrigin: cdn.origin, maxBytes: 2000, expect: 'image' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'status' && err.status === 403,
  );
  assert.deepEqual(filesIn(dir), []);
});

test('a redirect off the allow-list is refused before it is followed, and leaves no file', async (t) => {
  const cdn = await fakeCdn(t, (_req, res) => {
    res.writeHead(302, { location: 'https://evil.example/' });
    res.end();
  });
  const dir = join(tempDir(), 'thumbs');
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/x.jpg`, join(dir, 'A.jpg'), { userAgent: null, testOrigin: cdn.origin, maxBytes: 2000, expect: 'image' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'refused',
  );
  assert.deepEqual(filesIn(dir), []);
  assert.equal(cdn.seen.length, 1);
});

test('redirects on the allow-list are followed by hand, three at most, each hop checked again', async (t) => {
  const cdn = await fakeCdn(t, (req, res) => {
    const hop = Number(/^\/hop\/(\d+)/.exec(req.url ?? '')?.[1] ?? NaN);
    if (hop > 0) {
      res.writeHead(hop % 2 === 0 ? 301 : 307, { location: `/hop/${hop - 1}` });
      res.end();
      return;
    }
    jpeg(res, 10);
  });
  const opts = { userAgent: UA, testOrigin: cdn.origin, range: 'bytes=0-9' };
  const res = await cdnFetch(`${cdn.origin}/hop/3`, opts);
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, 10);
  assert.deepEqual(
    cdn.seen.map((s) => s.url),
    ['/hop/3', '/hop/2', '/hop/1', '/hop/0'],
  );
  assert.ok(cdn.seen.every((s) => s.headers.range === 'bytes=0-9' && s.headers['user-agent'] === UA), 'every hop sends the same headers');

  await assert.rejects(cdnFetch(`${cdn.origin}/hop/4`, opts), (err: unknown) => err instanceof CdnError && err.reason === 'redirects');
});

test('a link off the allow-list is refused without any request', async (t) => {
  const other = await fakeCdn(t, (_req, res) => jpeg(res, 10));
  await assert.rejects(
    cdnFetch(`${other.origin}/x.jpg`, { userAgent: null, testOrigin: 'http://127.0.0.1:1' }),
    (err: unknown) => err instanceof CdnError && err.reason === 'refused',
  );
  assert.equal(other.seen.length, 0);
});

test('the Referer is sent only when asked for, and an answer whose headers never come times out', async (t) => {
  const cdn = await fakeCdn(t, (req, res) => {
    if (req.url === '/silent') return; // never answers
    jpeg(res, 10);
  });
  const res = await cdnFetch(`${cdn.origin}/x.jpg`, { userAgent: null, testOrigin: cdn.origin, sendReferer: true });
  await res.arrayBuffer();
  assert.equal(cdn.seen[0].headers.referer, 'https://www.instagram.com/');

  const dir = join(tempDir(), 'thumbs');
  await assert.rejects(
    saveCdnFile(`${cdn.origin}/silent`, join(dir, 'A.jpg'), {
      userAgent: null,
      testOrigin: cdn.origin,
      maxBytes: 2000,
      expect: 'image',
      headerTimeoutMs: 50,
    }),
    (err: unknown) => err instanceof CdnError && err.reason === 'timeout',
  );
  assert.deepEqual(filesIn(dir), []);
});
