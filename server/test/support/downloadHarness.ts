import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import type { DownloadsStatus } from '../../../shared/instagram.ts';
import { queueDownloads } from '../../src/downloads/queue.ts';
import { insertParsedPost } from '../../src/import/importer.ts';
import type { ParsedPost } from '../../src/import/parseExport.ts';
import { applyMedia } from '../../src/instagram/enrich.ts';
import { parseMedia } from '../../src/instagram/media.ts';
import type { ParsedMedia } from '../../src/instagram/media.ts';
import { makeParsedPost } from '../helpers.ts';
import type { TestAppOptions } from '../helpers.ts';
import { live } from './liveBridge.ts';
import type { Answers, LiveOptions } from './liveBridge.ts';

// Downloads over the whole app: a connected fake PostShelf Bridge extension, a fake clock and a local fake CDN that answers
// pictures as JPEG and `.mp4` links as video (see live). Nothing here reaches Instagram or its CDN.

export const GIB = 1024 ** 3;
/** The unit of the free-space guard (`downloads.minFreeGb`): a GB of 1,000,000,000 bytes, as Settings writes it. */
export const GB = 1000 ** 3;
/** A stand-in for an MP4: what the fake CDN answers for every `.mp4` link. */
export const VIDEO_BYTES = Buffer.from(Array.from({ length: 4000 }, (_, i) => i % 199));

/** A free-space reading of `bytes`, in the shape `fs.statfs` gives it. */
export const freeSpace = (bytes: number) => ({ bavail: BigInt(Math.floor(bytes / 4096)), bsize: 4096n });

/** The fake CDN's answer for a link (see fakeCdn): `null` lets the default JPEG answer. */
export type CdnAnswer = (url: string, res: ServerResponse, req: IncomingMessage) => boolean;

/** Answers `.mp4` links with VIDEO_BYTES as video/mp4, and leaves pictures to the fake CDN's JPEG. */
export function sendMedia(url: string, res: ServerResponse): boolean {
  if (!url.split('?')[0].endsWith('.mp4')) return false;
  res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO_BYTES.length });
  res.end(VIDEO_BYTES);
  return true;
}

/** Writes `media` (an Instagram media object) into the library as Instagram described it at `nowMs`. */
export function enrich(db: Database, media: Record<string, unknown>, nowMs: number): void {
  applyMedia(db, parseMedia(media) as ParsedMedia, { now: Math.floor(nowMs / 1000) });
}

type DownloadOptions = Omit<LiveOptions, 'downloads'> & {
  /** The free space the queue reads (100 GiB by default); `setFree` changes it. */
  free?: number;
  /** The queue's idle timeout (60 s by default). */
  idleMs?: number;
  /** Whether the app's queue starts (true by default). */
  start?: boolean;
};

/**
 * The app with its download queue started, a fake CDN answering media (`cdn` first, then `sendMedia`), and a
 * free-space reading the test sets. `build` gives the posts Instagram knows (see live).
 */
export async function downloadApp(t: TestContext, build: (cdn: string, nowMs: number) => Answers = () => ({}), opts: DownloadOptions = {}) {
  let free = opts.free ?? 100 * GIB;
  let statfsFails = false;
  const statfs = async () => {
    if (statfsFails) throw new Error('statfs failed');
    return freeSpace(free);
  };
  const downloads: TestAppOptions['downloads'] = { statfs, idleMs: opts.idleMs, start: opts.start ?? true };
  const custom = opts.cdn;
  const cdn: CdnAnswer = (url, res, req) => custom?.(url, res, req) || sendMedia(url, res);
  const s = await live(t, build, { ...opts, cdn, downloads });
  const mediaDir = s.config.mediaDir;
  /** A post with the given export fields (an uncaptioned reel by default). */
  const addPost = (shortcode: string, fields: Partial<ParsedPost> = {}) =>
    insertParsedPost(s.db, makeParsedPost({ shortcode, ...fields }), { importId: null, source: 'export' });
  const row = (id: number) => ({ ...(s.db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as Record<string, unknown>) });
  const state = (id: number) => row(id).download_state;
  /** Queues one post (the interactive lane) or several (the background lane), and wakes the queue. */
  const enqueue = async (...ids: number[]) => {
    const result = queueDownloads(s.db, { ids }, Math.floor(s.clock.now() / 1000));
    await s.downloads.wake();
    return result;
  };
  /** Moves the fake clock on (a quarter second at a time) while the sockets work in real time, until `done`. */
  const waitFor = async (done: () => boolean, what = 'a condition', maxSteps = 2000) => {
    for (let i = 0; i < maxSteps && !done(); i++) {
      await s.clock.advance(250);
      await sleep(2);
    }
    assert.ok(done(), `waited for ${what}`);
  };
  const files = (rel: string) => (existsSync(join(mediaDir, rel)) ? readdirSync(join(mediaDir, rel)).sort() : null);
  const statuses: DownloadsStatus[] = [];
  s.instagram.events.subscribe((e) => {
    if (e.type === 'downloads') statuses.push(e.data);
  });
  return {
    ...s,
    mediaDir,
    addPost,
    row,
    state,
    enqueue,
    waitFor,
    files,
    statuses,
    setFree: (bytes: number) => {
      free = bytes;
    },
    failStatfs: (fails: boolean) => {
      statfsFails = fails;
    },
  };
}
