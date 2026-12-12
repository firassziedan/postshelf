import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import type { InstagramStatus, ServerEvent } from '../../shared/instagram.ts';
import { loadConfig } from '../src/config.ts';
import { createServerEvents } from '../src/http/events.ts';
import { createInstagramService } from '../src/instagram/service.ts';
import { createTestDb, serveTestApp, tempDir, until } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';

const REAL_IO = { timeout: 10_000 };

/** One parsed piece of an event stream: an event with its JSON data, or a comment. */
type Piece = { event: string; data: unknown } | { comment: string };

/** Opens `/api/events` on the test server and splits what arrives into events and comments. */
function openEvents(port: number, headers: Record<string, string> = {}) {
  return new Promise<{ res: IncomingMessage; pieces: Piece[]; ended: Promise<void>; close(): void }>((resolve, reject) => {
    const req = httpGet({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const pieces: Piece[] = [];
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(':')) pieces.push({ comment: block.slice(1).trim() });
          else {
            const field = (name: string) => block.split('\n').find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
            pieces.push({ event: field('event') ?? '', data: JSON.parse(field('data') ?? 'null') });
          }
        }
      });
      const ended = new Promise<void>((done) => res.once('close', () => done()));
      resolve({ res, pieces, ended, close: () => req.destroy() });
    });
    req.on('error', reject);
  });
}

const events = (pieces: Piece[]) => pieces.filter((p): p is { event: string; data: InstagramStatus } => 'event' in p);

test('published events reach each subscriber until it unsubscribes; a failing one does not stop the rest', (t) => {
  const bus = createServerEvents();
  const seen: ServerEvent[] = [];
  const quiet = t.mock.method(console, 'error', () => {});
  bus.subscribe(() => {
    throw new Error('broken subscriber');
  });
  const off = bus.subscribe((e) => seen.push(e));
  const event: ServerEvent = { type: 'cards', data: [{ id: 1, downloadState: 'done' }] };
  bus.publish(event);
  assert.deepEqual(seen, [event]);
  assert.equal(quiet.mock.callCount(), 1);
  off();
  bus.publish(event);
  assert.equal(seen.length, 1);
});

test('instagram changes are pushed at once, then at most every 250 ms with the latest status', async (t) => {
  const clock = createFakeClock();
  const svc = createInstagramService({ db: createTestDb(), config: loadConfig({ IGD_DATA_DIR: tempDir() }), clock });
  t.after(() => svc.close());
  const seen: InstagramStatus[] = [];
  svc.events.subscribe((e) => {
    if (e.type === 'instagram') seen.push(e.data);
  });
  for (let i = 0; i < 10; i++) svc.pacer.noteActivity();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].pacer.interactive.open, true);
  svc.pacer.pause();
  await clock.advance(249);
  assert.equal(seen.length, 1);
  await clock.advance(1);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].pacer.pause?.kind, 'user');
  await clock.advance(10_000);
  assert.equal(seen.length, 2); // nothing changed since
  svc.pacer.resume();
  assert.equal(seen.length, 3);
  assert.equal(seen[2].pacer.pause, null);

  svc.pacer.pause();
  svc.close(); // the push waiting for its turn is dropped
  await clock.advance(1000);
  assert.equal(seen.length, 3);
  assert.equal(clock.pending(), 0);
});

test('GET /api/events streams the statuses on connect and after a change, with keep-alives', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t, { keepAliveMs: 30 });
  const stream = await openEvents(ctx.port);
  t.after(() => stream.close());
  assert.equal(stream.res.statusCode, 200);
  assert.equal(stream.res.headers['content-type'], 'text/event-stream');
  assert.equal(stream.res.headers['cache-control'], 'no-store');
  assert.equal(stream.res.headers['x-frame-options'], 'DENY');
  assert.equal(stream.res.headers['content-security-policy'], "frame-ancestors 'none'");
  assert.equal(stream.res.headers['x-content-type-options'], 'nosniff');
  assert.equal(stream.res.headers['cross-origin-resource-policy'], 'same-origin');

  // On connect: Instagram's status, then the sync's and the download queue's (a page opened mid-sync or mid-download
  // shows the progress at once).
  await until(() => events(stream.pieces).length === 3);
  const [first, sync, downloads] = events(stream.pieces);
  assert.equal(first.event, 'instagram');
  assert.deepEqual(first.data, ctx.instagram.status());
  assert.equal(sync.event, 'sync');
  assert.deepEqual(sync.data, ctx.instagram.sync.status());
  assert.equal(downloads.event, 'downloads');
  assert.deepEqual(downloads.data, ctx.downloads.status());

  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/instagram/pause',
    headers: { host: `127.0.0.1:${ctx.port}`, 'x-requested-by': 'postshelf' },
  });
  assert.equal(res.statusCode, 200);
  await until(() => events(stream.pieces).length === 4);
  const fourth = events(stream.pieces)[3];
  assert.equal(fourth.event, 'instagram');
  assert.equal(fourth.data.pacer.pause?.kind, 'user');
  assert.equal(events(stream.pieces).length, 4, 'the sync is off and nothing is queued, so a pause changes neither');
  await until(() => stream.pieces.some((p) => 'comment' in p && p.comment === 'keep-alive'));
});

test('a client that goes away is unsubscribed, a cross-site page is refused, and closing the app ends every stream', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t);
  let active = 0;
  const { subscribe } = ctx.instagram.events;
  ctx.instagram.events.subscribe = (fn) => {
    active += 1;
    const off = subscribe(fn);
    return () => {
      active -= 1;
      off();
    };
  };
  const leaving = await openEvents(ctx.port);
  await until(() => active === 1);
  leaving.close();
  await until(() => active === 0);

  const crossSite = await openEvents(ctx.port, { 'sec-fetch-site': 'cross-site' });
  assert.equal(crossSite.res.statusCode, 403);
  crossSite.close();

  const staying = await openEvents(ctx.port);
  await until(() => active === 1);
  await ctx.app.close(); // would hang if the open stream kept the server up
  await staying.ended;
  assert.equal(active, 0);
});
