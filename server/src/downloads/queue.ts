import { statfs as fsStatfs } from 'node:fs/promises';
import type { Database } from 'node:sqlite';
import type { CardPatch, DownloadsStatus, Lane } from '../../../shared/instagram.ts';
import type { BulkSelector } from '../../../shared/types.ts';
import type { AppConfig } from '../config.ts';
import { withTransaction } from '../db/transaction.ts';
import { systemClock } from '../instagram/clock.ts';
import type { Clock } from '../instagram/clock.ts';
import { IgUnavailableError } from '../instagram/errors.ts';
import { REFRESH_MARGIN_S } from '../instagram/playback.ts';
import { selectorIds } from '../library/bulk.ts';
import { ValidationError } from '../library/errors.ts';
import { cardsByIds, DOWNLOADED } from '../library/query.ts';
import { nowSeconds } from '../library/util.ts';
import { freeSpaceDir, mediaReachable, removePartials, removePostDir } from './files.ts';
import { DOWNLOAD_IDLE_MS, downloadPost, instagramHold } from './job.ts';
import type { DownloadService, InstagramHold, Job, JobContext } from './job.ts';

export type { DownloadService } from './job.ts';
export { DOWNLOAD_IDLE_MS, DOWNLOAD_MAX_BYTES } from './job.ts';

// The download queue (spec §8.5, P11): posts.download_state is the queue, ordered by download_requested_at (a single
// Download click first), so it survives restarts. Two downloads run at once (see job.ts for one): each gets fresh
// links through the lane it was queued in when its own are missing or about to expire, saves every slide from the CDN
// into the post's folder, writes post.json last, and only then is the post marked done: a folder without post.json is
// never a download.

/** Downloads that run at once. */
export const DOWNLOAD_WORKERS = 2;
/** While free space is below the guard, it is measured again this often. */
export const DISK_RECHECK_MS = 60_000;
/** The free space downloads leave on the disk unless the user sets another (the `downloads.minFreeGb` setting). */
export const DEFAULT_MIN_FREE_GB = 5;
const MIN_FREE_KEY = 'downloads.minFreeGb';
/** The guard's unit: a GB of 1,000,000,000 bytes, as Settings and the README write it (and macOS counts disks). */
const GB = 1000 ** 3;
/** Progress goes out at most this often; every change of state goes out at once. */
const PROGRESS_PUSH_MS = 1000;

// ------------------------------------------------------------------------------------------------------------------
// Queueing and the free-space setting
// ------------------------------------------------------------------------------------------------------------------

const QUEUE = `UPDATE posts SET download_state = 'queued', download_lane = ?, download_requested_at = ?, download_error = NULL
  WHERE download_state IN ('none', 'failed') AND id IN (SELECT value FROM json_each(?))`;
const EXISTING = 'SELECT count(*) AS n FROM posts WHERE id IN (SELECT value FROM json_each(?))';

/**
 * Queues the selected posts that are not downloaded (`none`) or whose download failed, clearing the error; those that
 * are queued, downloading or done are skipped. One post by id is the user waiting, so its links are refreshed through
 * the interactive lane; anything more is background work (§10). `now` is unix seconds. Ids that are not posts count as
 * neither queued nor skipped.
 */
export function queueDownloads(db: Database, selector: BulkSelector, now: number = nowSeconds()): { queued: number; skipped: number } {
  return withTransaction(db, () => {
    const ids = selectorIds(db, selector);
    if (ids.length === 0) return { queued: 0, skipped: 0 };
    const lane: Lane = 'ids' in selector && new Set(ids).size === 1 ? 'interactive' : 'background';
    const json = JSON.stringify(ids);
    const queued = Number(db.prepare(QUEUE).run(lane, now, json).changes);
    const { n } = db.prepare(EXISTING).get(json) as { n: number };
    return { queued, skipped: n - queued };
  });
}

/** The free space (GB) downloads keep on the disk: the setting, or the default when it is unset or unreadable. */
export function minFreeGb(db: Database): number {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(MIN_FREE_KEY) as { value: string } | undefined;
  const gb = row === undefined ? Number.NaN : Number(row.value);
  return Number.isInteger(gb) && gb >= 1 && gb <= 500 ? gb : DEFAULT_MIN_FREE_GB;
}

/** Sets the free-space guard: a whole number of GB from 1 to 500. */
export function setMinFreeGb(db: Database, gb: number): void {
  if (!Number.isInteger(gb) || gb < 1 || gb > 500) throw new ValidationError('minFreeGb must be a whole number from 1 to 500');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    MIN_FREE_KEY,
    String(gb),
  );
}

// ------------------------------------------------------------------------------------------------------------------
// The queue
// ------------------------------------------------------------------------------------------------------------------

/** A free-space reading, as `fs.promises.statfs` gives it. */
export type StatFs = (path: string) => Promise<{ bavail: bigint | number; bsize: bigint | number }>;
export type DownloadQueueDeps = {
  db: Database;
  config: AppConfig;
  svc: DownloadService;
  clock?: Clock;
  /** `fs.promises.statfs` unless a test reads another disk. */
  statfs?: StatFs;
  /** `DOWNLOAD_IDLE_MS` unless a test needs it shorter. */
  idleMs?: number;
};

export type DownloadQueue = {
  /** A server start: posts left `downloading` are queued again (P11), stray `.partial` files go, and the work begins. */
  start(): void;
  /**
   * Looks at the queue again: after posts were queued, the guard changed or the status was asked for. The free space
   * is measured anew (resolving once it is) and the status published.
   */
  wake(): Promise<void>;
  status(): DownloadsStatus;
  /** Stops the download of `postId` if one is under way, resolving once it has stopped and removed what it wrote. */
  cancel(postId: number): Promise<void>;
  /** Stops for good: running downloads are given up and nothing more is written, resolving once they have stopped. */
  close(): Promise<void>;
};

const QUEUED = "download_state <> 'none' AND download_state = 'queued' AND id NOT IN (SELECT value FROM json_each(?))";
// Needs no refresh: its links stay good past the margin (the `?`), or Instagram no longer shows it.
const NO_REFRESH = "(ig_status = 'unavailable' OR (media_json IS NOT NULL AND media_urls_expire_at > ?))";
/** The posts that may start while `hold` holds refreshes back: any, those needing none, or those plus single clicks. */
const mayStart = (hold: InstagramHold | null): string =>
  hold === null ? '1' : hold.reason === 'budget' ? `(download_lane = 'interactive' OR ${NO_REFRESH})` : NO_REFRESH;
const PICK = (allowed: string) => `SELECT id, shortcode FROM posts WHERE ${QUEUED} AND coalesce(${allowed}, 0)
  ORDER BY download_lane = 'interactive' DESC, download_requested_at, id LIMIT 1`;
const HELD_BACK = (allowed: string) => `SELECT 1 FROM posts WHERE ${QUEUED} AND NOT coalesce(${allowed}, 0) LIMIT 1`;
const BEGIN = "UPDATE posts SET download_state = 'downloading', download_error = NULL WHERE id = ? AND download_state = 'queued'";
const DONE = `UPDATE posts SET download_state = 'done', download_dir = ?, download_bytes = ?, downloaded_at = ?, download_error = NULL
  WHERE id = ? AND download_state = 'downloading'`;
// The folder is forgotten only once it is gone, so a removal that failed is swept again at the next start.
const FAILED = `UPDATE posts SET download_state = 'failed', download_error = ?, download_bytes = NULL, downloaded_at = NULL,
  download_dir = CASE WHEN ? = 1 THEN NULL ELSE download_dir END WHERE id = ? AND download_state = 'downloading'`;
const REQUEUE = `UPDATE posts SET download_state = 'queued', download_lane = coalesce(?, download_lane),
  download_dir = CASE WHEN ? = 1 THEN NULL ELSE download_dir END WHERE id = ? AND download_state = 'downloading'`;
const RESET_RUNNING = "UPDATE posts SET download_state = 'queued' WHERE download_state <> 'none' AND download_state = 'downloading'";
const STRAY_DIRS = `SELECT download_dir FROM posts WHERE download_state <> 'none'
  AND download_state IN ('queued', 'downloading', 'failed') AND download_dir IS NOT NULL`;
const LANE_OF = 'SELECT download_lane AS lane FROM posts WHERE id = ?';
const COUNTS = "SELECT download_state AS state, count(*) AS n FROM posts WHERE download_state <> 'none' GROUP BY download_state";
const DONE_BYTES = `SELECT coalesce(sum(download_bytes), 0) AS bytes FROM posts WHERE ${DOWNLOADED}`;

/**
 * The queue. It runs once started, and looks for work whenever a download ends, it is woken, the free space is measured
 * again, or Instagram's state changes while downloads wait for it.
 * - Before a download starts, and before each of its slides, the free space must be at least the guard; otherwise
 *   nothing starts (`blocked: 'disk_low'`, a reading that fails counts as none), it is measured again every minute,
 *   and a download stopped between slides goes back in the queue.
 * - While Instagram is paused or PostShelf Bridge is away, only posts whose links are fresh start (`blocked: 'paused'` /
 *   `'not_connected'` while others wait). While the background lane's budget is used up, bulk posts that need fresh
 *   links do not start either, a bulk refresh still waiting its turn gives its slot back, and the queue looks again a
 *   second after the budget frees up (`blocked: 'budget'`, `retryAt`); a single Download still goes, in its own lane
 *   (P53). So no slot is ever held while Instagram cannot be asked.
 * - An interactive refresh the pacer refuses (the user went away, its budget, a slow-down) moves the job to the
 *   background lane. A post Instagram no longer shows fails at once, with no request.
 * - A link the CDN refuses is refreshed once and tried once more. Any other failure fails the download with its words.
 *   A failed download, or one put back, leaves no folder.
 */
export function createDownloadQueue(deps: DownloadQueueDeps): DownloadQueue {
  const { db, config, svc } = deps;
  const clock = deps.clock ?? systemClock;
  const statfs = deps.statfs ?? fsStatfs;
  const idleMs = deps.idleMs ?? DOWNLOAD_IDLE_MS;
  const { mediaDir } = config;
  const running = new Map<number, Job>();
  // Put back to wait for something, and for what: not taken again until that changes ('wake': until the queue is woken).
  const held = new Map<number, InstagramHold['reason'] | 'wake'>();
  let started = false;
  let closed = false;
  let ready: Promise<void> = Promise.resolve(); // the sweep of stray .partial files, before any download
  let pumping = false;
  let again = false;
  let freeBytes: number | null = null;
  let diskLow = false;
  let igWait: InstagramHold['reason'] | null = null; // posts that need fresh links wait for this
  let waitUntil: number | null = null; // the budget's reset, while they wait for it
  let recheck: AbortController | null = null;
  let budgetWake: { at: number; timer: AbortController } | null = null;
  let lastSent = '';
  let lastProgress = -Infinity;
  const nowS = () => Math.floor(clock.now() / 1000);

  function status(): DownloadsStatus {
    const counts = { queued: 0, downloading: 0, done: 0, failed: 0 };
    for (const { state, n } of db.prepare(COUNTS).all() as { state: string; n: number }[])
      if (Object.hasOwn(counts, state)) counts[state as keyof typeof counts] = n;
    const { bytes } = db.prepare(DONE_BYTES).get() as { bytes: number };
    return {
      ...counts,
      doneBytes: bytes,
      freeBytes,
      minFreeBytes: minFreeGb(db) * GB,
      blocked: diskLow ? 'disk_low' : igWait,
      retryAt: !diskLow && igWait === 'budget' ? waitUntil : null,
      current: [...running.values()].map(({ postId, shortcode, bytes: done, totalBytes }) => ({ postId, shortcode, bytes: done, totalBytes })),
    };
  }

  /** Publishes the status when it differs from the last one published. */
  function publish(): void {
    if (closed) return;
    let data: DownloadsStatus;
    try {
      data = status();
    } catch (err) {
      return console.error('Downloads: could not read the queue to publish it:', err);
    }
    const text = JSON.stringify(data);
    if (text === lastSent) return;
    lastSent = text;
    svc.events.publish({ type: 'downloads', data });
  }

  function publishCards(postId: number): void {
    if (closed) return;
    const data: CardPatch[] = cardsByIds(db, [postId]).map(({ id, downloadState }) => ({ id, downloadState }));
    svc.events.publish({ type: 'cards', data });
  }

  /**
   * Reads the free space of the media folder's disk; `diskLow` says whether it is below the guard, or can't be read
   * (`freeBytes: null`). For a job (`forJob`), the media folder must be reachable first, and is made when only it is
   * missing (see mediaReachable): an unplugged disk holds the queue instead of failing it. For display (at start, on a
   * status read) it reads the media folder or its direct parent (see freeSpaceDir), and makes nothing.
   */
  async function measure(forJob = false): Promise<void> {
    let free: number | null = null;
    try {
      const dir = forJob ? ((await mediaReachable(mediaDir)) ? mediaDir : null) : await freeSpaceDir(mediaDir);
      if (dir !== null) {
        const { bavail, bsize } = await statfs(dir);
        free = Number(BigInt(bavail) * BigInt(bsize));
      }
    } catch {
      // No reading: the status says so (freeBytes null), and nothing starts.
    }
    freeBytes = free;
    diskLow = free === null || free < minFreeGb(db) * GB;
  }

  /** Measures for a job; out of reach or below the guard, it publishes that, and looks again in a minute. */
  async function diskAllows(): Promise<boolean> {
    await measure(true);
    if (closed) return false;
    if (!diskLow) return true;
    scheduleRecheck();
    publish();
    return false;
  }

  function scheduleRecheck(): void {
    if (recheck !== null || closed || !started) return;
    const timer = new AbortController();
    recheck = timer;
    const later = async () => {
      if (recheck !== timer) return;
      recheck = null;
      await measure(true);
      if (closed) return;
      if (!diskLow) held.clear();
      publish();
      void pump(); // still low, it waits another minute
    };
    clock.sleep(DISK_RECHECK_MS, timer.signal).then(later, () => {});
  }

  /** Looks again when the background budget frees up (a second after: the pacer counts a request to its hour's end). */
  function wakeAt(at: number): void {
    if (closed || budgetWake?.at === at) return;
    budgetWake?.timer.abort();
    const timer = new AbortController();
    budgetWake = { at, timer };
    const later = () => {
      if (budgetWake?.timer !== timer) return;
      budgetWake = null;
      void pump();
    };
    clock.sleep(Math.max(0, at - clock.now()) + 1000, timer.signal).then(later, () => {});
  }

  /**
   * The next post to download: a single click first, then in the order they were queued. While Instagram holds
   * refreshes back (see InstagramHold) only the posts that need none (or, on the budget, single clicks) may start, so
   * none keeps a slot while it waits. What that leaves queued is what the queue says it waits for, and until when.
   */
  function pick(): { id: number; shortcode: string } | undefined {
    const hold = instagramHold(svc.status());
    // A post held for one reason is free to go once that reason is over, even if another holds now (P54).
    for (const [id, why] of held) if (hold === null || (why !== 'wake' && why !== hold.reason)) held.delete(id);
    const allowed = mayStart(hold);
    const fresh = hold === null ? [] : [nowS() + REFRESH_MARGIN_S];
    const next = db.prepare(PICK(allowed)).get(JSON.stringify([...running.keys(), ...held.keys()]), ...fresh) as
      | { id: number; shortcode: string }
      | undefined;
    const heldBack = hold !== null && (held.size > 0 || db.prepare(HELD_BACK(allowed)).get(JSON.stringify([...running.keys()]), ...fresh) !== undefined);
    igWait = heldBack ? hold.reason : null;
    waitUntil = heldBack ? hold.retryAt : null;
    if (igWait === 'budget' && waitUntil !== null) wakeAt(waitUntil);
    return next;
  }

  /** Starts downloads while there is room, work and free space. One at a time, whoever calls. */
  async function pump(): Promise<void> {
    if (!started || closed) return;
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    try {
      await ready;
      do {
        again = false;
        while (!closed && running.size < DOWNLOAD_WORKERS) {
          const next = pick();
          if (next === undefined || !(await diskAllows()) || closed) break;
          begin(next.id, next.shortcode);
        }
      } while (again && !closed);
    } catch (err) {
      console.error('Downloads: the queue stopped looking for work:', err);
    } finally {
      pumping = false;
      publish();
    }
  }

  function begin(postId: number, shortcode: string): void {
    if (db.prepare(BEGIN).run(postId).changes === 0) return; // no longer queued
    const job: Job = { postId, shortcode, stop: new AbortController(), refresh: null, dir: null, doneBytes: 0, bytes: 0, totalBytes: null, done: Promise.resolve() };
    running.set(postId, job);
    publishCards(postId);
    publish();
    job.done = run(job)
      .catch((err) => console.error('Downloads: a download stopped unexpectedly:', err))
      .finally(() => {
        running.delete(postId);
        if (closed) return;
        publish();
        void pump();
      });
  }

  const context: JobContext = {
    db,
    config,
    svc,
    idleMs,
    nowS,
    diskAllows,
    progressed() {
      if (clock.now() - lastProgress < PROGRESS_PUSH_MS) return;
      lastProgress = clock.now();
      publish();
    },
  };

  /** Runs one download, then writes what became of it: done, failed, or back in the queue (and what it waits for). */
  async function run(job: Job): Promise<void> {
    const outcome = await downloadPost(context, job);
    if (closed) return; // the next start finds it downloading, and queues it again
    if (job.stop.signal.aborted) {
      // Cancelled (Delete download): the post is reset by the caller, and what this job wrote goes.
      if (job.dir !== null) await removePostDir(mediaDir, job.dir).catch((err) => console.error('Downloads: could not remove a folder:', err));
      return;
    }
    if (outcome.type === 'done') db.prepare(DONE).run(outcome.dir, outcome.bytes, nowS(), job.postId);
    else {
      const removed = job.dir !== null && (await removePostDir(mediaDir, job.dir).then(() => true, () => false));
      if (closed || job.stop.signal.aborted) return;
      if (outcome.type === 'failed') db.prepare(FAILED).run(outcome.message, removed ? 1 : 0, job.postId);
      else {
        db.prepare(REQUEUE).run(outcome.lane ?? null, removed ? 1 : 0, job.postId);
        // Below the guard it is simply taken again: the free space is measured before it starts. Waiting for Instagram,
        // it is held for what holds refreshes back now, unless that has ended already (an event the queue then missed);
        // the next pick says what the queue waits for. A single Download is never held on the background budget, which
        // does not hold its lane (P54).
        if (outcome.wait === 'disk_low') diskLow = true;
        else if (outcome.wait !== null) {
          const hold = instagramHold(svc.status());
          const lane = (db.prepare(LANE_OF).get(job.postId) as { lane: Lane | null } | undefined)?.lane;
          if (hold !== null && !(hold.reason === 'budget' && lane === 'interactive')) held.set(job.postId, hold.reason);
        }
        if (outcome.hold === true) held.set(job.postId, 'wake');
      }
    }
    publishCards(job.postId);
  }

  /** The stray `.partial` files a stopped process left in the folders of posts still in the queue or failed. */
  async function sweep(): Promise<void> {
    try {
      for (const { download_dir } of db.prepare(STRAY_DIRS).all() as { download_dir: string }[])
        await removePartials(mediaDir, download_dir).catch((err) => console.error('Downloads: could not sweep a folder:', err));
    } catch (err) {
      console.error('Downloads: could not sweep stray files:', err);
    }
  }

  // Instagram's status: once the background budget is used up, a bulk refresh still waiting its turn in the pacer gives
  // its slot back (P53; none is in flight then, as a request in flight is not counted yet). While posts wait for
  // Instagram, a change of what holds them back is a chance to go on.
  const unsubscribe = svc.events.subscribe((e) => {
    if (e.type !== 'instagram' || closed || !started) return;
    const hold = instagramHold(e.data);
    if (hold?.reason === 'budget') for (const job of running.values()) if (job.refresh?.lane === 'background') job.refresh.stop.abort();
    if (igWait !== null && (hold?.reason ?? null) !== igWait) void pump();
  });

  return {
    start() {
      if (started || closed) return;
      started = true;
      db.prepare(RESET_RUNNING).run();
      ready = sweep();
      void measure().then(publish); // Settings shows the free space from the start, with nothing queued too
      void pump();
    },
    async wake() {
      if (closed) return;
      held.clear();
      await measure();
      if (closed) return;
      publish();
      void pump();
    },
    status,
    cancel(postId) {
      const job = running.get(postId);
      if (job === undefined) return Promise.resolve();
      job.stop.abort(new IgUnavailableError('cancelled'));
      return job.done;
    },
    async close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      recheck?.abort();
      recheck = null;
      budgetWake?.timer.abort();
      budgetWake = null;
      const jobs = [...running.values()];
      for (const job of jobs) job.stop.abort(new IgUnavailableError('cancelled'));
      await Promise.all(jobs.map((job) => job.done));
    },
  };
}
