import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import WebSocket from 'ws';
import type { BridgeResponse } from '../../shared/instagram.ts';
import { HELLO_TIMEOUT_MS, PING_INTERVAL_MS, SILENCE_LIMIT_MS } from '../src/bridge/hub.ts';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { BRIDGE_PROTOCOL } from '../src/bridge/protocol.ts';
import { BridgeUnavailableError } from '../src/instagram/errors.ts';
import { savedFeedPath } from '../src/instagram/feed.ts';
import { serveTestApp, until } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';
import { connectFakeExtension, FAKE_EXTENSION_ORIGIN } from './support/fakeExtension.ts';

const PAGE: BridgeResponse = {
  status: 200,
  finalUrl: 'https://www.instagram.com/api/v1/feed/saved/posts/?count=50',
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: '{"items":[],"status":"ok"}',
};
const REAL_IO = { timeout: 10_000 };
const SEC = 1000;

async function setup(t: TestContext) {
  const clock = createFakeClock();
  const ctx = await serveTestApp(t, { clock });
  return { ...ctx, clock, code: getPairingCode(ctx.db) };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/** A bare client that speaks only when told to: what it receives is kept in `received`, by type. */
async function openRaw(ctx: Ctx) {
  const socket = new WebSocket(`ws://127.0.0.1:${ctx.port}/api/bridge`, [BRIDGE_PROTOCOL, ctx.code], {
    origin: FAKE_EXTENSION_ORIGIN,
  });
  const received: string[] = [];
  socket.on('message', (data) => received.push((JSON.parse(String(data)) as { type: string }).type));
  const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const send = (message: object) => socket.send(JSON.stringify(message));
  const hello = async () => {
    send({ type: 'hello', version: '1', igUserId: '111', userAgent: 'raw', tabReady: true });
    await until(() => received.includes('welcome'));
  };
  return { socket, received, closed, send, hello, isOpen: () => socket.readyState === WebSocket.OPEN };
}

test('a newer authenticated connection replaces the older one, which closes with 4000', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const respond = () => new Promise<never>(() => {});
  const first = await connectFakeExtension({ port: ctx.port, token: ctx.code, respond });
  const rejected = assert.rejects(
    ctx.instagram.hub.transport(savedFeedPath(null)),
    (err) => err instanceof BridgeUnavailableError && err.reason === 'timeout',
  );
  await until(() => first.jobs.length === 1);
  const second = await connectFakeExtension({ port: ctx.port, token: ctx.code, respond: () => PAGE });
  assert.equal(await first.closed, 4000);
  await rejected; // the job the first one had may have been sent
  assert.equal(ctx.instagram.hub.state().connected, true);
  assert.deepEqual(await ctx.instagram.hub.transport(savedFeedPath(null)), PAGE);
  assert.equal(second.jobs.length, 1);
});

test('a connection that says no hello within 5 s is closed with 4001', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const raw = await openRaw(ctx);
  await ctx.clock.advance(HELLO_TIMEOUT_MS - 1);
  assert.equal(raw.isOpen(), true);
  // Until its hello, the extension is not connected, so no job goes to it.
  assert.equal(ctx.instagram.hub.state().connected, false);
  await assert.rejects(
    ctx.instagram.hub.transport(savedFeedPath(null)),
    (err) => err instanceof BridgeUnavailableError && err.reason === 'not_connected',
  );
  await ctx.clock.advance(1);
  assert.equal(await raw.closed, 4001);
  assert.deepEqual(raw.received, []);
});

test('the server pings every 20 s and drops a connection silent for 60 s; any message counts', REAL_IO, async (t) => {
  const ctx = await setup(t);
  assert.equal(PING_INTERVAL_MS, 20 * SEC);
  assert.equal(SILENCE_LIMIT_MS, 60 * SEC);
  const raw = await openRaw(ctx);
  await raw.hello(); // heard at 0
  await ctx.clock.advance(20 * SEC);
  await until(() => raw.received.filter((type) => type === 'ping').length === 1);
  await ctx.clock.advance(30 * SEC); // 50 s
  await until(() => raw.received.filter((type) => type === 'ping').length === 2);
  // The client speaks at 50 s: its own ping, answered with a pong.
  raw.send({ type: 'ping' });
  await until(() => raw.received.includes('pong'));
  await ctx.clock.advance(59 * SEC); // 109 s: 59 s of silence
  assert.equal(raw.isOpen(), true);
  assert.equal(ctx.instagram.hub.state().connected, true);
  await ctx.clock.advance(1 * SEC); // 110 s: 60 s of silence
  await raw.closed;
  assert.equal(ctx.instagram.hub.state().connected, false);
});

test('a hello and a status update what the dashboard shows', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const raw = await openRaw(ctx);
  raw.send({ type: 'hello', version: '0.2.0', igUserId: null, userAgent: 'Chrome/130', tabReady: false });
  await until(() => raw.received.includes('welcome'));
  const { hub } = ctx.instagram;
  assert.equal(hub.state().tabReady, false);
  assert.equal(hub.state().igUserId, null);
  assert.equal(hub.state().extensionVersion, '0.2.0');
  raw.send({ type: 'status', igUserId: '111', tabReady: true });
  await until(() => hub.state().tabReady);
  assert.equal(hub.state().igUserId, '111');
  // Malformed and binary messages are ignored, and the connection stays.
  raw.send({ type: 'status', igUserId: '111', tabReady: false, extra: true });
  raw.socket.send(Buffer.from([1, 2, 3]), { binary: true });
  raw.send({ type: 'ping' });
  await until(() => raw.received.includes('pong'));
  assert.equal(hub.state().tabReady, true);
  assert.equal(raw.isOpen(), true);
});

test('a plain request to the socket path, HEAD included, never touches the connection', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const fake = await connectFakeExtension({ port: ctx.port, token: ctx.code, respond: () => PAGE });
  const headers = {
    host: `127.0.0.1:${ctx.port}`,
    origin: FAKE_EXTENSION_ORIGIN,
    'sec-websocket-protocol': `${BRIDGE_PROTOCOL}, ${ctx.code}`,
  };
  for (const method of ['GET', 'HEAD'] as const)
    assert.equal((await ctx.app.inject({ method, url: '/api/bridge', headers })).statusCode, 404, method);
  assert.equal(ctx.instagram.hub.state().connected, true);
  assert.deepEqual(await ctx.instagram.hub.transport(savedFeedPath(null)), PAGE);
  assert.equal(fake.jobs.length, 1);
});

test('closing the app closes the extension socket and leaves no timer behind', REAL_IO, async (t) => {
  const ctx = await setup(t);
  const fake = await connectFakeExtension({ port: ctx.port, token: ctx.code, respond: () => new Promise<never>(() => {}) });
  const rejected = assert.rejects(ctx.instagram.hub.transport(savedFeedPath(null)));
  await until(() => fake.jobs.length === 1);
  assert.ok(ctx.clock.pending() > 0); // the ping watch and the job timeout
  await ctx.app.close();
  await fake.closed;
  await rejected;
  assert.equal(ctx.clock.pending(), 0);
});
