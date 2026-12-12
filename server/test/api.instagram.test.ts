import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { IgRequestEntry, InstagramStatus, ProbeReport } from '../../shared/instagram.ts';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { logRequest } from '../src/instagram/requestLog.ts';
import { buildTestApp, serveTestApp } from './helpers.ts';
import { connectFakeExtension } from './support/fakeExtension.ts';

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

async function setup(t: TestContext) {
  const ctx = await buildTestApp();
  t.after(() => ctx.app.close());
  return ctx;
}

const get = (app: FastifyInstance, url: string) => app.inject({ url, headers: HOST });
const post = (app: FastifyInstance, url: string, headers: Record<string, string> = WRITE) =>
  app.inject({ method: 'POST', url, headers });

test('GET /api/instagram/status: the bridge and the pacer', async (t) => {
  const { app } = await setup(t);
  const res = await get(app, '/api/instagram/status');
  assert.equal(res.statusCode, 200);
  const status = res.json() as InstagramStatus;
  assert.deepEqual(status.bridge, {
    paired: false,
    connected: false,
    tabReady: false,
    extensionVersion: null,
    igUserId: null,
    boundAccount: null,
    userAgent: null,
  });
  assert.deepEqual(Object.keys(status).sort(), ['bridge', 'pacer']);
  assert.equal(status.pacer.pause, null);
  assert.equal(status.pacer.inFlight, false);
  assert.equal(status.pacer.interactive.perDay, 600);
  assert.equal(status.pacer.background.perHour, 300);
});

test('the pairing code is made once, never cached, and replaced on request', async (t) => {
  const { app } = await setup(t);
  const first = await get(app, '/api/instagram/pairing');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  const { code } = first.json() as { code: string };
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual((await get(app, '/api/instagram/pairing')).json(), { code });

  assert.equal((await post(app, '/api/instagram/pairing/regenerate', HOST)).statusCode, 403);
  const next = await post(app, '/api/instagram/pairing/regenerate');
  assert.equal(next.statusCode, 200);
  assert.equal(next.headers['cache-control'], 'no-store');
  const fresh = (next.json() as { code: string }).code;
  assert.match(fresh, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(fresh, code);
  assert.deepEqual((await get(app, '/api/instagram/pairing')).json(), { code: fresh });
});

test('pause and resume answer with the new status', async (t) => {
  const { app } = await setup(t);
  assert.equal((await post(app, '/api/instagram/pause', HOST)).statusCode, 403);
  const paused = await post(app, '/api/instagram/pause');
  assert.equal(paused.statusCode, 200);
  const status = paused.json() as InstagramStatus;
  assert.equal(status.pacer.pause?.kind, 'user');
  assert.equal(status.pacer.pause?.reason, 'Paused by you.');
  assert.equal(((await get(app, '/api/instagram/status')).json() as InstagramStatus).pacer.pause?.kind, 'user');

  const resumed = await post(app, '/api/instagram/resume');
  assert.equal(resumed.statusCode, 200);
  assert.equal((resumed.json() as InstagramStatus).pacer.pause, null);
  assert.equal(((await get(app, '/api/instagram/status')).json() as InstagramStatus).pacer.pause, null);
});

test('activity opens the interactive lane', async (t) => {
  const { app } = await setup(t);
  assert.equal(((await get(app, '/api/instagram/status')).json() as InstagramStatus).pacer.interactive.open, false);
  assert.equal((await post(app, '/api/instagram/activity', HOST)).statusCode, 403);
  const res = await post(app, '/api/instagram/activity');
  assert.equal(res.statusCode, 204);
  assert.equal(res.body, '');
  assert.equal(((await get(app, '/api/instagram/status')).json() as InstagramStatus).pacer.interactive.open, true);
});

test('GET /api/instagram/requests: newest first, exactly the log fields, 1 to 200 (50 by default)', async (t) => {
  const { app, db } = await setup(t);
  assert.deepEqual((await get(app, '/api/instagram/requests')).json(), []);
  const now = Date.now();
  for (let i = 0; i < 60; i++)
    logRequest(db, { at: now - 60_000 + i * 1000, lane: i % 2 ? 'interactive' : 'background', kind: 'media_info', status: 200, outcome: 'ok', ms: 5 });

  const entries = (await get(app, '/api/instagram/requests')).json() as IgRequestEntry[];
  assert.equal(entries.length, 50);
  for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['at', 'kind', 'lane', 'ms', 'outcome', 'status']);
  assert.deepEqual(entries[0], { at: now - 1000, lane: 'interactive', kind: 'media_info', status: 200, outcome: 'ok', ms: 5 });
  assert.ok(entries.every((entry, i) => i === 0 || entry.at < entries[i - 1].at));
  assert.equal(((await get(app, '/api/instagram/requests?limit=1')).json() as IgRequestEntry[]).length, 1);
  assert.equal(((await get(app, '/api/instagram/requests?limit=200')).json() as IgRequestEntry[]).length, 60);

  for (const bad of ['0', '201', '-1', 'abc', '1.5', '', '1e2']) {
    const res = await get(app, `/api/instagram/requests?limit=${bad}`);
    assert.equal(res.statusCode, 400, bad);
    assert.equal(res.json().code, 'VALIDATION');
  }
});

const probe = (app: FastifyInstance, body: unknown, headers: Record<string, string> = WRITE) =>
  app.inject({ method: 'POST', url: '/api/instagram/probe', headers, payload: body as object });

test('POST /api/instagram/probe checks its body, and is not ready without the bridge', async (t) => {
  const { app, instagram } = await setup(t);
  assert.equal((await probe(app, { feedPages: 1, mediaInfo: [] }, HOST)).statusCode, 403);
  for (const bad of [
    {},
    { feedPages: 0, mediaInfo: [] },
    { feedPages: 4, mediaInfo: [] },
    { feedPages: 1.5, mediaInfo: [] },
    { feedPages: '1', mediaInfo: [] },
    { feedPages: 1 },
    { feedPages: 1, mediaInfo: ['a', 'b', 'c', 'd'] },
    { feedPages: 1, mediaInfo: ['../x'] },
    { feedPages: 1, mediaInfo: [''] },
    { feedPages: 1, mediaInfo: ['A'.repeat(65)] },
    { feedPages: 1, mediaInfo: [], extra: true },
  ]) {
    const res = await probe(app, bad);
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
  }
  const res = await probe(app, { feedPages: 1, mediaInfo: [] });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().code, 'NOT_READY');
  assert.match(res.json().error, /PostShelf Bridge is not connected/);
  assert.equal(instagram.pacer.status().inFlight, false);
});

test('POST /api/instagram/probe runs through the connected bridge, and is not ready while paused', async (t) => {
  const cdn = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    res.end(Buffer.alloc(100));
  });
  await new Promise<void>((resolve) => cdn.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => cdn.close(() => resolve())));
  const origin = `http://127.0.0.1:${(cdn.address() as { port: number }).port}`;
  const media = (code: string) => ({
    code,
    media_type: 1,
    image_versions2: { candidates: [{ width: 1080, height: 1350, url: `${origin}/v/${code}.jpg?oe=1` }] },
  });
  const page = { items: [media('AAAAAAAAAAA'), media('BBBBBBBBBBB')].map((m) => ({ media: m })), more_available: true, status: 'ok' };

  const ctx = await serveTestApp(t, { config: { testCdnOrigin: origin } });
  const fake = await connectFakeExtension({
    port: ctx.port,
    token: getPairingCode(ctx.db),
    respond: (path) => ({
      status: 200,
      finalUrl: `https://www.instagram.com${path}`,
      redirected: false,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(page),
    }),
  });
  t.after(() => fake.close());

  const res = await probe(ctx.app, { feedPages: 1, mediaInfo: [] }, { ...WRITE, host: `127.0.0.1:${ctx.port}` });
  assert.equal(res.statusCode, 200);
  const report = res.json() as ProbeReport;
  assert.equal(report.requests, 1);
  assert.equal(report.pages[0].itemCount, 2);
  assert.equal(report.stopped, null);
  assert.equal(report.cdn[0].plain.status, 200);
  assert.deepEqual(fake.jobs, ['/api/v1/feed/saved/posts/?count=50']);

  ctx.instagram.pacer.pause();
  const paused = await probe(ctx.app, { feedPages: 1, mediaInfo: [] }, { ...WRITE, host: `127.0.0.1:${ctx.port}` });
  assert.equal(paused.statusCode, 409);
  assert.equal(paused.json().code, 'NOT_READY');
  assert.equal(fake.jobs.length, 1);
});
