import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import type { InstagramStatus, Lane } from '../../../shared/instagram.ts';
import type { AppConfig } from '../config.ts';
import { CdnError, saveCdnFile } from '../instagram/cdn.ts';
import { IgHardStopError, IgRequestError, IgUnavailableError } from '../instagram/errors.ts';
import type { MediaItem } from '../instagram/media.ts';
import { isVideo, REFRESH_MARGIN_S, STREAM_REFRESH_COOLDOWN_S, storedItems, UNAVAILABLE_MESSAGE } from '../instagram/playback.ts';
import type { InstagramService } from '../instagram/service.ts';
import { getPost } from '../library/posts.ts';
import { downloadDirFor, itemFileName, makePostDir, MediaPathError, MediaUnreachableError, PARTIAL_SUFFIX, POST_JSON, postJson, removePostDir } from './files.ts';

// One download, start to end (the queue runs two at a time): fresh links through the job's lane when its own are
// missing or about to expire, the post's folder emptied and recorded, every slide from the CDN, then post.json. It
// never writes the post's state: it answers what became of the job, and the queue writes that.

/** The largest file one slide may be. */
export const DOWNLOAD_MAX_BYTES = 2 * 1024 ** 3;
/** With no bytes from the CDN for this long, a download is given up. There is no overall deadline: videos are big. */
export const DOWNLOAD_IDLE_MS = 60_000;
/** What the CDN answers for a link that has expired (or was withdrawn). */
const EXPIRED_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);
const IDLE_MESSAGE = 'The CDN stopped sending the file.';
const NO_MEDIA = 'Instagram sent no photo or video for this post.';

const JOB_POST = `SELECT shortcode, owner_username, ig_status, media_json, media_urls_expire_at, enriched_at, download_lane,
  download_dir FROM posts WHERE id = ?`;
const SET_DIR = "UPDATE posts SET download_dir = ? WHERE id = ? AND download_state = 'downloading'";
// On a case-insensitive disk (macOS) two codes that differ only in case would share a folder.
const DIR_TAKEN = "SELECT 1 FROM posts WHERE id <> ? AND download_state <> 'none' AND download_dir = ? COLLATE NOCASE";
const LABEL_NAMES = `SELECT l.name AS name FROM post_labels pl JOIN labels l ON l.id = pl.label_id WHERE pl.post_id = ?
  ORDER BY l.name COLLATE NOCASE, l.id`;
const FOLDER_NAMES = `SELECT f.name AS name FROM folder_posts fp JOIN folders f ON f.id = fp.folder_id WHERE fp.post_id = ?
  ORDER BY f.position, f.id`;

/** What a download uses of the Instagram service; the service is one. */
export type DownloadService = Pick<InstagramService, 'refreshMedia' | 'status' | 'events'> & { hub: Pick<InstagramService['hub'], 'state'> };

/**
 * A download under way. `dir` is its folder once it has one; the bytes are the whole post's, `totalBytes` estimated.
 * `refresh` is set while it waits for fresh links: in which lane, and how the queue takes its slot back (P53).
 */
export type Job = {
  postId: number;
  shortcode: string;
  stop: AbortController;
  refresh: { lane: Lane; stop: AbortController } | null;
  dir: string | null;
  doneBytes: number;
  bytes: number;
  totalBytes: number | null;
  done: Promise<void>;
};

/** Why downloads that need Instagram wait: it is paused (by the user, a hard stop or 429s), or PostShelf Bridge is away. */
export type IgWait = 'paused' | 'not_connected';

/**
 * What keeps posts that need fresh links from starting now: Instagram paused or PostShelf Bridge away (every post), or the
 * background lane's budget used up (`budget`: bulk posts only, as a single Download refreshes in the interactive lane,
 * which has its own budget). `retryAt` (epoch ms) is when the budget frees up.
 */
export type InstagramHold = { reason: IgWait | 'budget'; retryAt: number | null };

/**
 * What became of a job: done (its folder and the bytes in it), failed with words, or back in the queue: waiting for
 * something (`wait`), in the background lane, or held until the queue is woken.
 */
export type Outcome =
  | { type: 'done'; dir: string; bytes: number }
  | { type: 'failed'; message: string }
  | { type: 'requeue'; wait: InstagramHold['reason'] | 'disk_low' | null; lane?: 'background'; hold?: boolean };

/** What a download needs of the queue: the app, its time, the free-space guard and a way to report progress. */
export type JobContext = {
  db: Database;
  config: AppConfig;
  svc: DownloadService;
  idleMs: number;
  /** Unix seconds now. */
  nowS(): number;
  /** Whether the media folder is reachable and its free space at least the guard now (the queue measures it). */
  diskAllows(): Promise<boolean>;
  /** The job's bytes moved. */
  progressed(): void;
};

type JobPost = {
  shortcode: string;
  owner_username: string | null;
  ig_status: string;
  media_json: string | null;
  media_urls_expire_at: number | null;
  enriched_at: number | null;
  download_lane: Lane | null;
  download_dir: string | null;
};

/** Instagram cannot be asked now, and why; null when it can. */
export const igReason = ({ bridge, pacer }: InstagramStatus): IgWait | null =>
  pacer.pause !== null ? 'paused' : bridge.connected ? null : 'not_connected';

/** What holds refreshes back now (see InstagramHold); null when nothing does. The budget is the pacer's own count. */
export function instagramHold(ig: InstagramStatus): InstagramHold | null {
  const reason = igReason(ig);
  if (reason !== null) return { reason, retryAt: null };
  const { usedHour, perHour, usedToday, perDay, resetAt } = ig.pacer.background;
  const spent = resetAt !== null || usedHour >= perHour || usedToday >= perDay;
  return spent ? { reason: 'budget', retryAt: resetAt } : null;
}

/** Whether a post's links are missing, or expire within `REFRESH_MARGIN_S` of `nowS` (unix seconds). */
const needsRefresh = (post: JobPost, nowS: number): boolean =>
  post.media_urls_expire_at === null || post.media_urls_expire_at - nowS <= REFRESH_MARGIN_S || storedItems(post.media_json).length === 0;

/** A link the CDN refused as expired. */
const isExpired = (err: unknown): err is CdnError & { status: number } =>
  err instanceof CdnError && err.reason === 'status' && err.status !== null && EXPIRED_STATUSES.has(err.status);

/** The free space went below the guard between two slides. */
class DiskLowError extends Error {}

/** A failure in the app's words. */
function failureMessage(err: unknown): string {
  if (isExpired(err)) return `The CDN refused this post's links (${err.status}). Try again later.`;
  if (err instanceof CdnError || err instanceof IgRequestError || err instanceof MediaPathError) return err.message;
  if (err instanceof TypeError && err.message === 'fetch failed') return 'The CDN could not be reached.';
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC') return 'The disk is full.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'The media folder cannot be written to.';
  if (typeof code === 'string') return `The files could not be saved (${code}).`;
  return err instanceof Error && err.message !== '' ? err.message : 'Something went wrong.';
}

/**
 * Downloads `job`'s post; resolves with what became of it, never rejects. A post Instagram no longer shows fails at
 * once, with no request. A link the CDN refuses is refreshed once and tried once more, never more. A job whose `stop`
 * aborts (Delete download, the app closing) ends as soon as it can, and its outcome is then not the queue's to write.
 */
export async function downloadPost(ctx: JobContext, job: Job): Promise<Outcome> {
  const { db, nowS } = ctx;
  const readPost = () => db.prepare(JOB_POST).get(job.postId) as JobPost | undefined;
  try {
    let post = readPost();
    if (post === undefined) return { type: 'failed', message: 'The post is no longer in the library.' };
    if (post.ig_status === 'unavailable') return { type: 'failed', message: UNAVAILABLE_MESSAGE };
    // Nothing is spent on a post that can't be written: a refresh costs an Instagram request.
    if (!(await ctx.diskAllows())) return { type: 'requeue', wait: 'disk_low' };
    let refreshed = false;
    if (needsRefresh(post, nowS())) {
      const instead = await refresh(ctx, job, post);
      if (instead !== null) return instead;
      refreshed = true;
      post = readPost() ?? post;
    }
    for (;;) {
      const items = storedItems(post.media_json);
      if (items.length === 0) return { type: 'failed', message: NO_MEDIA };
      // A refresh can wait its turn a long while: the disk may have gone meanwhile.
      if (refreshed && !(await ctx.diskAllows())) return { type: 'requeue', wait: 'disk_low' };
      const dir = await prepareDir(ctx, job, post);
      try {
        return await saveAll(ctx, job, dir, items);
      } catch (err) {
        // A refused link gets one refresh and one more try; not when Instagram has only just given it.
        const justGiven = post.enriched_at !== null && nowS() - post.enriched_at < STREAM_REFRESH_COOLDOWN_S;
        if (refreshed || justGiven || !isExpired(err) || job.stop.signal.aborted) throw err;
        const instead = await refresh(ctx, job, post);
        if (instead !== null) return instead;
        refreshed = true;
        post = readPost() ?? post;
      }
    }
  } catch (err) {
    const outOfReach = err instanceof DiskLowError || err instanceof MediaUnreachableError;
    return outOfReach ? { type: 'requeue', wait: 'disk_low' } : { type: 'failed', message: failureMessage(err) };
  }
}

/**
 * Fresh links through the job's lane; null once the post has them, or what becomes of the job instead. A pause or IG
 * Bridge away holds every refresh; a used-up background budget holds the background lane's only (P53), so the job
 * goes back in the queue at once instead of keeping its slot while the pacer waits for the budget.
 */
async function refresh({ db, svc, nowS }: JobContext, job: Job, post: JobPost): Promise<Outcome | null> {
  const lane: Lane = post.download_lane ?? 'background';
  const hold = instagramHold(svc.status());
  if (hold !== null && (hold.reason !== 'budget' || lane === 'background')) return { type: 'requeue', wait: hold.reason };
  const stop = new AbortController();
  job.refresh = { lane, stop };
  try {
    const result = await svc.refreshMedia(job.postId, { lane, signal: AbortSignal.any([job.stop.signal, stop.signal]) });
    return result === 'unavailable' ? { type: 'failed', message: UNAVAILABLE_MESSAGE } : null;
  } catch (err) {
    if (job.stop.signal.aborted) throw err;
    // The queue took the slot back: the background budget ran out while this refresh waited its turn (P53). The request
    // that used the budget up may have been this one: its answer is written within the same turn, so once that turn is
    // over, links that are fresh now mean the download goes on.
    if (stop.signal.aborted) {
      await new Promise((resolve) => setImmediate(resolve));
      const now = db.prepare(JOB_POST).get(job.postId) as JobPost | undefined;
      return now !== undefined && !needsRefresh(now, nowS()) ? null : { type: 'requeue', wait: 'budget' };
    }
    if (err instanceof IgHardStopError) return { type: 'requeue', wait: 'paused' };
    if (!(err instanceof IgUnavailableError)) throw err;
    if (err.reason === 'paused' || err.reason === 'not_connected') return { type: 'requeue', wait: err.reason };
    // The interactive lane refused (the user went away, its budget, a slow-down): the background lane waits instead.
    if (lane === 'interactive' && err.reason !== 'cancelled') return { type: 'requeue', wait: null, lane: 'background' };
    // Refused for no reason of the job's (the service is closing): it waits until the queue is woken.
    return { type: 'requeue', wait: null, hold: true };
  } finally {
    job.refresh = null;
  }
}

/** The post's folder, emptied of an earlier attempt, recorded before anything is written into it, and made. */
async function prepareDir({ db, config }: JobContext, job: Job, post: JobPost): Promise<string> {
  let rel = downloadDirFor({ ownerUsername: post.owner_username, shortcode: post.shortcode });
  if (db.prepare(DIR_TAKEN).get(job.postId, rel) !== undefined) rel = `${rel}-${job.postId}`;
  if (post.download_dir !== null && post.download_dir !== rel) await removePostDir(config.mediaDir, post.download_dir);
  await removePostDir(config.mediaDir, rel);
  db.prepare(SET_DIR).run(rel, job.postId);
  job.dir = rel;
  return makePostDir(config.mediaDir, rel);
}

/** Every slide into `dir` in order, then post.json; resolves with the bytes the folder holds. */
async function saveAll(ctx: JobContext, job: Job, dir: string, items: MediaItem[]): Promise<Outcome> {
  const { db } = ctx;
  const files: string[] = [];
  job.doneBytes = 0;
  for (const [i, item] of items.entries()) {
    if (!(await ctx.diskAllows())) throw new DiskLowError();
    const expect = isVideo(item) ? 'video' : 'image';
    const name = itemFileName(i + 1, expect);
    const url = isVideo(item) ? item.videoUrl : item.imageUrl;
    job.doneBytes += await saveItem(ctx, job, url, join(dir, name), expect, i, items.length);
    files.push(name);
  }
  const detail = getPost(db, job.postId);
  if (detail === null) throw new Error('The post is no longer in the library.');
  const names = (sql: string) => (db.prepare(sql).all(job.postId) as { name: string }[]).map((r) => r.name);
  const sidecar = postJson(detail, names(LABEL_NAMES), names(FOLDER_NAMES), files, ctx.nowS());
  const partial = join(dir, `${POST_JSON}${PARTIAL_SUFFIX}`);
  await writeFile(partial, sidecar);
  await rename(partial, join(dir, POST_JSON));
  return { type: 'done', dir: job.dir ?? '', bytes: job.doneBytes + Buffer.byteLength(sidecar) };
}

/** One slide from the CDN, given up when no bytes come for the idle timeout; resolves with its size. */
async function saveItem(ctx: JobContext, job: Job, url: string, dest: string, expect: 'image' | 'video', index: number, count: number): Promise<number> {
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new CdnError('timeout', IDLE_MESSAGE)), ctx.idleMs);
    timer.unref();
  };
  const onProgress = (written: number, length: number | null) => {
    arm();
    job.bytes = job.doneBytes + written;
    // Slides still to come count as large as the average so far: the CDN gives each one's size only as it starts.
    job.totalBytes = length === null ? null : Math.round(((job.doneBytes + length) / (index + 1)) * count);
    ctx.progressed();
  };
  arm();
  try {
    const signal = AbortSignal.any([job.stop.signal, idle.signal]);
    const options = { userAgent: ctx.svc.hub.state().userAgent, testOrigin: ctx.config.testCdnOrigin, signal, maxBytes: DOWNLOAD_MAX_BYTES, expect, onProgress };
    return (await saveCdnFile(url, dest, options)).bytes;
  } catch (err) {
    if (idle.signal.aborted && !job.stop.signal.aborted) throw idle.signal.reason;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
