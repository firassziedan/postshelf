import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import WebSocket from 'ws';
import type { BridgeResponse } from '../../shared/instagram.ts';
import { getPairingCode } from '../src/bridge/pairing.ts';
import * as server from '../src/bridge/protocol.ts';
import { mediaInfoPath, savedFeedPath } from '../src/instagram/feed.ts';
import { freePort, serveTestApp, until } from './helpers.ts';
import { FAKE_EXTENSION_ORIGIN } from './support/fakeExtension.ts';

// The PostShelf Bridge extension (`extension/`) is plain JavaScript that Chrome loads as is. These tests hold it to the
// server's side of the bridge: the same protocol constants, and its real connection and job modules working against
// the real server. Nothing here talks to Instagram: the "Instagram tab" is a fake whose page answers a fixture.

/** Loads one of the extension's modules (a computed URL, since they have no type declarations). */
const extensionModule = (path: string): Promise<any> => import(new URL(`../../extension/${path}`, import.meta.url).href);

const FEED_BODY = readFileSync(new URL('./fixtures/ig/saved_feed_page.json', import.meta.url), 'utf8');
const REAL_IO = { timeout: 10_000 };

test('the extension uses the same bridge protocol, job allow-list and close codes as the server', async () => {
  const extension = await extensionModule('lib/protocol.js');
  assert.equal(extension.BRIDGE_PROTOCOL, server.BRIDGE_PROTOCOL);
  assert.equal(extension.JOB_PATH_PATTERN.source, server.JOB_PATH_PATTERN.source);
  assert.equal(extension.JOB_PATH_PATTERN.flags, server.JOB_PATH_PATTERN.flags);
  assert.deepEqual(
    [extension.CLOSE_REPLACED, extension.CLOSE_NO_HELLO, extension.CLOSE_UNPAIRED],
    [server.CLOSE_REPLACED, server.CLOSE_NO_HELLO, server.CLOSE_UNPAIRED],
  );
  for (const path of [savedFeedPath(null), savedFeedPath('QVFE+abc/='), mediaInfoPath('3544444444444444444'), '/api/v1/web/save/1/', ''])
    assert.equal(extension.isAllowedJobPath(path), server.isAllowedJobPath(path), path);
});

/** A `ws` client that, like Chrome, sends the extension's origin with the handshake. */
class ExtensionSocket extends WebSocket {
  constructor(url: string, protocols: string[]) {
    super(url, protocols, { origin: FAKE_EXTENSION_ORIGIN });
  }
}

/**
 * A Chrome with one instagram.com tab, opened once the test says so. Its executeScript runs the injected function as
 * Chrome would (rebuilt from its source) over a page whose cookies say `ds_user_id=111` and whose fetch answers the
 * saved-feed fixture, recording each path it was asked for.
 */
function fakeInstagramChrome() {
  const tabs: { id: number; url: string; status: string }[] = [];
  const fetched: string[] = [];
  const page = {
    location: { origin: 'https://www.instagram.com' },
    document: { cookie: 'csrftoken=csrf-secret; ds_user_id=111; sessionid=session-secret' },
    sessionStorage: { getItem: () => null },
    fetch: async (path: string) => {
      fetched.push(path);
      return {
        status: 200,
        url: `https://www.instagram.com${path}`,
        redirected: false,
        headers: { get: (name: string) => (name === 'content-type' ? 'application/json; charset=utf-8' : null) },
        text: async () => FEED_BODY,
      };
    },
  };
  const chrome = {
    tabs: {
      query: async () => tabs.map((tab) => ({ ...tab })),
      get: async (id: number) => ({ ...tabs.find((tab) => tab.id === id) }),
      create: async () => {
        throw new Error('The test never lets the extension open a tab');
      },
      update: async () => ({}),
      onUpdated: { addListener() {}, removeListener() {} },
      onRemoved: { addListener() {}, removeListener() {} },
    },
    scripting: {
      async executeScript(injection: { target: { tabId: number }; func: (...args: unknown[]) => unknown; args?: unknown[] }) {
        // The page's globals, for the length of one injection (the test runs nothing else that reads them).
        const saved = {
          location: Reflect.get(globalThis, 'location'),
          document: Reflect.get(globalThis, 'document'),
          sessionStorage: globalThis.sessionStorage,
          fetch: globalThis.fetch,
        };
        Object.defineProperties(globalThis, {
          location: { value: page.location, configurable: true, writable: true },
          document: { value: page.document, configurable: true, writable: true },
          sessionStorage: { value: page.sessionStorage, configurable: true, writable: true },
          fetch: { value: page.fetch, configurable: true, writable: true },
        });
        try {
          const rebuilt = new Function(`return (${injection.func.toString()});`)();
          return [{ frameId: 0, result: await rebuilt(...(injection.args ?? [])) }];
        } finally {
          for (const [name, value] of Object.entries(saved))
            Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
        }
      },
    },
    storage: { session: { get: async () => ({}), set: async () => {} } },
  };
  return { chrome, fetched, openTab: () => tabs.push({ id: 7, url: 'https://www.instagram.com/', status: 'complete' }) };
}

test('end to end: the real extension modules pair with the real server and answer its jobs', REAL_IO, async (t) => {
  const ctx = await serveTestApp(t);
  const code = getPairingCode(ctx.db);
  const { checkPairing, createConnection } = await extensionModule('lib/connection.js');
  const { createJobRunner } = await extensionModule('lib/jobs.js');

  // The popup's check: Chrome adds the extension's Origin to it; Node's fetch is told to.
  const fetchImpl = (url: string, init: RequestInit) =>
    fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), origin: FAKE_EXTENSION_ORIGIN } });
  assert.equal(await checkPairing({ fetchImpl, port: ctx.port, code: 'not-the-code' }), 'bad_code');
  assert.equal(await checkPairing({ fetchImpl, port: await freePort(), code }), 'not_running');
  assert.equal(await checkPairing({ fetchImpl, port: ctx.port, code }), 'ok');

  const browser = fakeInstagramChrome();
  const connection = createConnection({
    WebSocketImpl: ExtensionSocket,
    storage: { get: async () => ({ port: ctx.port, code }) },
    runner: createJobRunner({ chrome: browser.chrome }),
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (id: NodeJS.Timeout) => clearTimeout(id),
    version: '0.2.0',
    userAgent: 'Mozilla/5.0 (PostShelf Bridge end-to-end test)',
  });
  t.after(() => connection.stop());
  connection.start();
  const hub = ctx.instagram.hub;
  // The hub counts the hello; the extension counts the welcome that answers it.
  await until(() => hub.state().connected && connection.state().status === 'connected');
  assert.deepEqual(hub.state(), {
    paired: true,
    connected: true,
    tabReady: false,
    extensionVersion: '0.2.0',
    igUserId: null,
    boundAccount: null,
    userAgent: 'Mozilla/5.0 (PostShelf Bridge end-to-end test)',
  });

  // The user opens Instagram: the next look at the tab reports it with a status message.
  browser.openTab();
  await connection.refresh();
  await until(() => hub.state().tabReady);
  assert.equal(hub.state().igUserId, '111');

  const expected: BridgeResponse = {
    status: 200,
    finalUrl: `https://www.instagram.com${savedFeedPath(null)}`,
    redirected: false,
    contentType: 'application/json; charset=utf-8',
    body: FEED_BODY,
  };
  assert.deepEqual(await hub.transport(savedFeedPath(null)), expected);
  assert.deepEqual(browser.fetched, [savedFeedPath(null)]);
  assert.equal(hub.state().boundAccount, '111');

  connection.stop();
  await until(() => !hub.state().connected);
});
