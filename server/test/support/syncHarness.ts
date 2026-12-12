import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import type { Database } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import type { BridgeResponse, BridgeState, CardPatch, InstagramStatus, SyncStatus } from '../../../shared/instagram.ts';
import { loadConfig } from '../../src/config.ts';
import type { AppConfig } from '../../src/config.ts';
import { createServerEvents } from '../../src/http/events.ts';
import { insertParsedPost } from '../../src/import/importer.ts';
import { createInstagramApi } from '../../src/instagram/api.ts';
import { createPacer } from '../../src/instagram/pacer.ts';
import type { Transport } from '../../src/instagram/pacer.ts';
import { createSync } from '../../src/instagram/sync.ts';
import { createTestDb, makeParsedPost, tempDir } from '../helpers.ts';
import { fakeCdn } from './fakeCdn.ts';
import { createFakeClock } from './fakeClock.ts';
import type { FakeClock } from './fakeClock.ts';
import { igAnswer, igReel, NOT_FOUND_BODY } from './igAnswers.ts';

// The saved-posts sync over the real pacer and API adapter, with a scripted transport in place of PostShelf Bridge, a fake
// clock and a local fake CDN (see sync.test.ts). Nothing here reaches Instagram or its CDN.

export const NOW = Date.UTC(2026, 9, 26, 12);
export const HOUR = 3_600_000;
const ANSWER_MS = 500;
const UA = 'Mozilla/5.0 (Test UA)';

/** One page of the made-up saved feed: its posts, newest first, and what it says about the next page. */
export type Page = { codes: string[]; next: string | null; more?: boolean };
/** The feed by the `max_id` that asks for each page (`''` for the first). */
export type Feed = Record<string, Page>;

export const cursorOf = (path: string) => new URL(path, 'https://www.instagram.com').searchParams.get('max_id') ?? '';
export const CHECKPOINT = (path: string) => igAnswer(path, 400, { message: 'checkpoint_required', status: 'fail' });
export const STUCK = (path: string) => igAnswer(path, 572, { status: 'fail' });
/** A 200 whose body is no saved-feed page: it has no `items`. */
export const GARBLED = (path: string) => igAnswer(path, 200, { status: 'ok' });

function pageAnswer(path: string, cdn: string, page: Page): BridgeResponse {
  return igAnswer(path, 200, {
    items: page.codes.map((code) => ({ media: igReel(code, cdn, NOW, { caption: `Caption of ${code} #SyncTag` }) })),
    num_results: page.codes.length,
    more_available: page.more ?? true,
    ...(page.next !== null && { next_max_id: page.next }),
    status: 'ok',
  });
}

type Cdn = { origin: string; seen: unknown[] };
type Options = {
  feed: Feed;
  /** Answers a call instead of the feed when it returns something; `db` shows what is stored at that moment. */
  answer?: (path: string, n: number, db: Database) => BridgeResponse | undefined;
  /** Columns of `ig_sync` to set before the sync starts. */
  row?: Record<string, string | number | null>;
  connected?: boolean;
  /** How the fake CDN answers (see fakeCdn). */
  cdnAnswer?: (url: string, res: ServerResponse) => boolean;
  /** Another run's database, CDN and config: a restart. */
  reuse?: { db: Database; cdn: Cdn; config: AppConfig };
  /** Runs on the database before the sync is created. */
  before?: (db: Database) => void;
};

export function setRow(db: Database, fields: Record<string, string | number | null>): void {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE ig_sync SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = 1`).run(...keys.map((k) => fields[k]));
}
export const syncRow = (db: Database): Record<string, unknown> => ({ ...(db.prepare('SELECT * FROM ig_sync WHERE id = 1').get() as object) });
export const postRow = (db: Database, code: string): Record<string, unknown> => ({
  ...(db.prepare('SELECT * FROM posts WHERE shortcode = ?').get(code) as object),
});
export const addPost = (db: Database, code: string) =>
  insertParsedPost(db, makeParsedPost({ shortcode: code, savedAt: 1000, ownerUsername: 'export_owner' }), { importId: null, source: 'export' });

/**
 * The sync over the real pacer (random gaps at their shortest) and API, with a transport that answers from `feed`
 * after `ANSWER_MS` of fake time, and an PostShelf Bridge stand-in whose connection the test switches. Every pacer change is
 * published as an `instagram` event, as the service does.
 */
export async function harness(t: TestContext, opts: Options) {
  const cdn: Cdn = opts.reuse?.cdn ?? (await fakeCdn(t, opts.cdnAnswer));
  const db = opts.reuse?.db ?? createTestDb();
  const config = opts.reuse?.config ?? { ...loadConfig({ IGD_DATA_DIR: tempDir() }), testCdnOrigin: cdn.origin };
  const clock = createFakeClock(NOW);
  if (opts.row) setRow(db, opts.row);
  opts.before?.(db);
  const jobs: string[] = [];
  const transport: Transport = async (path, signal) => {
    jobs.push(path);
    const n = jobs.length - 1;
    await clock.sleep(ANSWER_MS, signal);
    const forced = opts.answer?.(path, n, db);
    if (forced !== undefined) return forced;
    const page = opts.feed[cursorOf(path)];
    return page === undefined ? igAnswer(path, 404, NOT_FOUND_BODY) : pageAnswer(path, cdn.origin, page);
  };
  let connected = opts.connected ?? true;
  const bridge = (): BridgeState => ({
    paired: true,
    connected,
    tabReady: connected,
    extensionVersion: connected ? 'test' : null,
    igUserId: connected ? '111' : null,
    boundAccount: '111',
    userAgent: connected ? UA : null,
  });
  const events = createServerEvents();
  const status = (): InstagramStatus => ({ bridge: bridge(), pacer: pacer.status() });
  const announce = () => events.publish({ type: 'instagram', data: status() });
  const pacer = createPacer({ db, transport, clock, random: () => 0, onChange: announce });
  const sync = createSync({ db, config, svc: { api: createInstagramApi(pacer), hub: { state: bridge }, events, status }, clock });
  const published: SyncStatus[] = [];
  const cards: CardPatch[] = [];
  events.subscribe((e) => {
    if (e.type === 'sync') published.push(e.data);
    if (e.type === 'cards') cards.push(...e.data);
  });
  const close = () => {
    sync.close();
    pacer.close();
  };
  t.after(close);
  const announceConnected = (value: boolean) => {
    connected = value;
    announce();
  };
  return {
    db,
    cdn,
    config,
    clock,
    pacer,
    sync,
    jobs,
    published,
    cards,
    close,
    connect: () => announceConnected(true),
    disconnect: () => announceConnected(false),
  };
}

/** Moves the fake clock on a second at a time, letting the fake CDN answer in real time in between, until `done`. */
export async function drive(clock: FakeClock, done: () => boolean, maxSeconds = 2000): Promise<void> {
  for (let i = 0; i < maxSeconds && !done(); i++) {
    await clock.advance(1000);
    await sleep(1);
  }
  assert.ok(done(), `reached within ${maxSeconds} s of fake time`);
}
/** Lets `seconds` of fake time pass, the same way. */
export async function wait(clock: FakeClock, seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i++) {
    await clock.advance(1000);
    await sleep(1);
  }
}

export const lanes = (db: Database) => db.prepare('SELECT DISTINCT lane, kind FROM ig_requests').all().map((r) => ({ ...r }));
export const passDone = (db: Database) => () => syncRow(db).full_pass_completed_at !== null;
