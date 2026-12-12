import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import type { BridgeResponse, CardPatch } from '../../../shared/instagram.ts';
import { getPairingCode } from '../../src/bridge/pairing.ts';
import { insertParsedPost } from '../../src/import/importer.ts';
import { makeParsedPost, serveTestApp } from '../helpers.ts';
import type { TestAppOptions } from '../helpers.ts';
import { fakeCdn } from './fakeCdn.ts';
import { createFakeClock } from './fakeClock.ts';
import type { FakeClock } from './fakeClock.ts';
import { connectFakeExtension } from './fakeExtension.ts';
import { igResponder } from './igAnswers.ts';
import { track } from './pacerHarness.ts';

// The whole app over a fake clock, with a connected fake PostShelf Bridge extension and a local fake CDN: for the tests of
// the media refresh, playback and the stream proxy. Nothing here reaches Instagram or its CDN.

export type Answers = { medias?: Record<string, unknown>[]; pages?: Record<string, Record<string, unknown>[]> };

export type LiveOptions = {
  /** How long the fake extension takes to answer, in real ms. */
  delayMs?: number;
  /** How the fake CDN answers (see fakeCdn). */
  cdn?: Parameters<typeof fakeCdn>[1];
  /** Answers a job instead of the posts `build` gave; `answer` is the answer those posts would give. */
  respond?: (path: string, answer: (path: string) => BridgeResponse) => BridgeResponse;
  /** Whether the user counts as active, which opens the interactive lane (true by default). */
  active?: boolean;
  /** The download queue's options (see TestAppOptions). */
  downloads?: TestAppOptions['downloads'];
  /** Where downloads go (a folder in the app's temp dir by default). */
  mediaDir?: string;
};

/**
 * The app with a connected fake extension answering `build`'s posts (after `delayMs`), a fake CDN (answering with
 * `cdn` when given), and the interactive lane open unless `active` is false. `build` gets the fake CDN's origin and the
 * fake clock's time (epoch ms), which is what the links' expiry is counted from.
 */
export async function live(t: TestContext, build: (cdn: string, nowMs: number) => Answers, opts: LiveOptions = {}) {
  const { delayMs = 0, cdn: answerCdn, respond, active = true, downloads, mediaDir } = opts;
  const cdn = await fakeCdn(t, answerCdn);
  const clock = createFakeClock();
  const config = { testCdnOrigin: cdn.origin, ...(mediaDir !== undefined && { mediaDir }) };
  const ctx = await serveTestApp(t, { clock, config, downloads });
  const { medias = [], pages = {} } = build(cdn.origin, clock.now());
  const answer = igResponder(medias, pages);
  const fake = await connectFakeExtension({
    port: ctx.port,
    token: getPairingCode(ctx.db),
    respond: async (path) => {
      if (delayMs > 0) await sleep(delayMs);
      return respond ? respond(path, answer) : answer(path);
    },
  });
  t.after(() => fake.close());
  const cards: CardPatch[] = [];
  ctx.instagram.events.subscribe((e) => {
    if (e.type === 'cards') cards.push(...e.data);
  });
  if (active) ctx.instagram.pacer.noteActivity();
  const add = (code: string) =>
    insertParsedPost(ctx.db, makeParsedPost({ shortcode: code }), { importId: null, source: 'export' });
  return { ...ctx, clock, cdn, fake, cards, add };
}

/** Waits for `promise`, moving the fake clock along (the socket and the CDN answer in real time meanwhile). */
export async function settle<T>(clock: FakeClock, promise: Promise<T>): Promise<T> {
  const tracked = track(promise);
  for (let i = 0; !tracked.done && i < 400; i++) {
    await clock.advance(250);
    await sleep(2);
  }
  assert.ok(tracked.done, 'it settled');
  if ('error' in tracked && tracked.error !== undefined) throw tracked.error;
  return tracked.value as T;
}

/** The activity log's lanes and kinds, oldest first. */
export const lanes = (db: Database) => db.prepare('SELECT lane, kind FROM ig_requests ORDER BY id').all().map((r) => ({ ...r }));
