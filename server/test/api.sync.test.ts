import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { CardPatch, SyncStatus } from '../../shared/instagram.ts';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { savedFeedPath } from '../src/instagram/feed.ts';
import { buildTestApp, makeParsedPost, serveTestApp, until } from './helpers.ts';
import { fakeCdn } from './support/fakeCdn.ts';
import { createFakeClock } from './support/fakeClock.ts';
import type { FakeClock } from './support/fakeClock.ts';
import { connectFakeExtension } from './support/fakeExtension.ts';
import { igAnswer, igReel } from './support/igAnswers.ts';

// The sync's routes, and one run through a connected fake PostShelf Bridge extension whose progress reaches /api/events.
// Nothing here reaches Instagram or its CDN.

const REAL_IO = { timeout: 15_000 };
const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

const OFF: SyncStatus = {
  enabled: false,
  state: 'idle',
  waitingFor: null,
  mode: null,
  pagesDone: 0,
  itemsSeen: 0,
  added: 0,
  lastPageAt: null,
  fullPassCompletedAt: null,
  lastRunFinishedAt: null,
  error: null,
};

async function setup(t: TestContext) {
  const ctx = await buildTestApp();
  t.after(() => ctx.app.close());
  return ctx;
}

const getSync = (app: FastifyInstance) => app.inject({ url: '/api/instagram/sync', headers: HOST });
const postSync = (app: FastifyInstance, body: unknown, headers: Record<string, string> = WRITE) =>
  app.inject({ method: 'POST', url: '/api/instagram/sync', headers, payload: body as object });

test('GET /api/instagram/sync: off and idle until it is started', async (t) => {
  const { app } = await setup(t);
  const res = await getSync(app);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), OFF);
});

test('POST /api/instagram/sync starts, stops and syncs now, answering with the new status; anything else is refused', async (t) => {
  const { app, db } = await setup(t);
  const enabled = () => (db.prepare('SELECT enabled FROM ig_sync WHERE id = 1').get() as { enabled: number }).enabled;

  assert.equal((await postSync(app, { action: 'start' }, HOST)).statusCode, 403, 'a write needs the app’s header');
  for (const body of [{}, { action: 'go' }, { action: 'start', extra: 1 }, { action: 1 }, []]) {
    const res = await postSync(app, body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(enabled(), 0);

  const started = await postSync(app, { action: 'start' });
  assert.equal(started.statusCode, 200);
  assert.deepEqual(started.json(), { ...OFF, enabled: true, state: 'waiting', waitingFor: 'bridge' });
  assert.equal(enabled(), 1);
  assert.deepEqual((await getSync(app)).json(), started.json());

  const stopped = await postSync(app, { action: 'stop' });
  assert.equal(stopped.statusCode, 200);
  assert.deepEqual(stopped.json(), OFF);
  assert.equal(enabled(), 0);

  const now = await postSync(app, { action: 'now' });
  assert.equal(now.statusCode, 200);
  assert.deepEqual(now.json(), { ...OFF, enabled: true, state: 'waiting', waitingFor: 'bridge' });
  assert.equal(enabled(), 1);

  await app.inject({ method: 'POST', url: '/api/instagram/pause', headers: WRITE });
  assert.deepEqual((await getSync(app)).json(), { ...OFF, enabled: true, state: 'waiting', waitingFor: 'paused' });
});

/** One parsed event of an event stream. */
type Piece = { event: string; data: unknown };

/** Opens `/api/events` on the test server and collects the events that arrive. */
function openEvents(port: number) {
  return new Promise<{ res: IncomingMessage; pieces: Piece[]; close(): void }>((resolve, reject) => {
    const req = httpGet({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const pieces: Piece[] = [];
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(':')) continue;
          const field = (name: string) => block.split('\n').find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
          pieces.push({ event: field('event') ?? '', data: JSON.parse(field('data') ?? 'null') });
        }
      });
      resolve({ res, pieces, close: () => req.destroy() });
    });
    req.on('error', reject);
  });
}

/** Moves the fake clock on while the socket, the stream and the fake CDN answer in real time, until `done`. */
async function drive(clock: FakeClock, done: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !done(); i++) {
    await clock.advance(250);
    await sleep(2);
  }
  assert.ok(done(), 'it happened');
}

test('the sync runs through a connected PostShelf Bridge, and /api/events sends its status on connect and with every page', REAL_IO, async (t) => {
  const cdn = await fakeCdn(t);
  const clock = createFakeClock();
  const ctx = await serveTestApp(t, { clock, config: { testCdnOrigin: cdn.origin } });
  const known = insertParsedPost(ctx.db, makeParsedPost({ shortcode: 'KnownPost1' }), { importId: null, source: 'export' });

  const stream = await openEvents(ctx.port);
  t.after(() => stream.close());
  await until(() => stream.pieces.length >= 2);
  assert.deepEqual(stream.pieces.slice(0, 2).map((p) => p.event), ['instagram', 'sync'], 'a page opened now sees the sync at once');
  assert.deepEqual(stream.pieces[1].data, OFF);

  const started = await ctx.app.inject({
    method: 'POST',
    url: '/api/instagram/sync',
    headers: { host: `127.0.0.1:${ctx.port}`, 'x-requested-by': 'postshelf' },
    payload: { action: 'start' },
  });
  assert.equal(started.statusCode, 200);
  const syncs = () => stream.pieces.filter((p) => p.event === 'sync').map((p) => p.data as SyncStatus);
  await until(() => syncs().some((s) => s.enabled && s.waitingFor === 'bridge'));

  const feed = (path: string) =>
    igAnswer(path, 200, {
      items: ['KnownPost1', 'NewPost99'].map((code) => ({ media: igReel(code, cdn.origin, Date.now()) })),
      more_available: false,
      status: 'ok',
    });
  const fake = await connectFakeExtension({ port: ctx.port, token: getPairingCode(ctx.db), respond: feed });
  t.after(() => fake.close());
  await drive(clock, () => syncs().some((s) => s.fullPassCompletedAt !== null));

  assert.deepEqual(fake.jobs, [savedFeedPath(null)]);
  const last = syncs().at(-1) as SyncStatus;
  assert.equal(last.pagesDone, 1);
  assert.equal(last.itemsSeen, 2);
  assert.equal(last.added, 1);
  assert.equal(last.state, 'idle');
  assert.equal(last.mode, 'incremental');
  assert.deepEqual((await ctx.app.inject({ url: '/api/instagram/sync', headers: { host: `127.0.0.1:${ctx.port}` } })).json(), last);

  const added = ctx.db.prepare("SELECT id FROM posts WHERE shortcode = 'NewPost99' AND source = 'sync'").get() as { id: number };
  const cards = stream.pieces.filter((p) => p.event === 'cards').flatMap((p) => p.data as CardPatch[]);
  assert.deepEqual(cards.map((c) => c.id).sort(), [known, added.id].sort());
  assert.ok(cards.every((c) => c.thumbVersion !== null && c.igStatus === 'ok'), 'the tiles hear about their thumbnails');
  const lanes = ctx.db.prepare('SELECT lane FROM ig_requests').all().map((r) => r.lane);
  assert.deepEqual(lanes, ['background']);
});
