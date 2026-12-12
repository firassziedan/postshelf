import type { Database } from 'node:sqlite';
import type { InstagramStatus, SyncStatus } from '../../../shared/instagram.ts';
import type { PostKind } from '../../../shared/types.ts';
import type { AppConfig } from '../config.ts';
import { withTransaction } from '../db/transaction.ts';
import { insertParsedPost } from '../import/importer.ts';
import { canonicalShortcode } from '../import/instagramUrl.ts';
import type { ParsedPost } from '../import/parseExport.ts';
import { systemClock } from './clock.ts';
import type { Clock } from './clock.ts';
import { applyMedia, cardPatches } from './enrich.ts';
import { IgHardStopError, IgRequestError, IgUnavailableError } from './errors.ts';
import type { SavedFeedPage } from './feed.ts';
import type { ParsedMedia } from './media.ts';
import type { InstagramService } from './service.ts';
import { saveThumbnails } from './thumbs.ts';

// The saved-posts sync (spec §8.4): it reads the user's saved feed from Instagram one page at a time, newest saved
// first, through the background lane, so every post gets its enrichment and thumbnail and posts saved after the export
// join the library. The first run is a full pass to the end of the feed; later runs are incremental and end after two
// pages that added nothing. The cursor is saved after every page, so a pass spread over many sessions goes on where it
// was. A full pass is recorded as done only when Instagram says the feed ended: a readable page with `more_available`
// false (P57). It never writes what the user owns (P10): only Instagram's columns, and new posts.

/** After a full pass, an incremental run starts when PostShelf Bridge connects once the last run is this old (P13). */
export const INCREMENTAL_AFTER_MS = 6 * 60 * 60 * 1000;
/** An incremental run ends after this many pages in a row that added nothing. */
export const EMPTY_PAGES_TO_END = 2;
/** Failed attempts in a row at one cursor that make it stuck. Each attempt already has the pacer's own retries. */
export const ATTEMPTS_PER_CURSOR = 2;

const TOP_FAILED =
  'Instagram did not answer the first page of your saved posts. The sync tries again when PostShelf Bridge reconnects, or when you press Sync now.';
// Stored in `ig_sync.error` and read back when the sync is created, so this stop outlasts a restart: a fixed text.
const STUCK_AGAIN =
  "Instagram's saved feed stopped answering twice in this pass, so the sync stopped where it was. Press Sync now to try again; until then, posts it has not reached get their thumbnail when you open them.";
const STOPPED = 'The sync stopped. Press Sync now to go on.';

export type Sync = {
  /** Turns the sync on (P13): a pass under way goes on, and an incremental run starts if one is due. */
  start(): void;
  /** Turns it off. A request still waiting for its turn is given up; the cursor stays, for Start. */
  stop(): void;
  /** Sync now: turns it on, and starts an incremental run at once unless a run is under way. */
  runNow(): void;
  status(): SyncStatus;
  /** Stops for good: nothing more is asked, downloaded or written, and no listener is left. */
  close(): void;
};

/** What the sync uses of the Instagram service; the service is one. */
export type SyncService = Pick<InstagramService, 'api' | 'events' | 'status'> & { hub: Pick<InstagramService['hub'], 'state'> };
type SyncDeps = { db: Database; config: AppConfig; svc: SyncService; clock?: Clock };

/** The `ig_sync` row. Times are epoch ms. `mode` is the run's under way, or the last one's. */
type Row = {
  enabled: number;
  mode: 'full' | 'incremental' | null;
  cursor: string | null;
  pages_done: number;
  items_seen: number;
  added: number;
  last_page_at: number | null;
  full_pass_completed_at: number | null;
  last_run_finished_at: number | null;
  error: string | null;
};
type Applied = { postId: number; media: ParsedMedia };

const SELECT = `SELECT enabled, mode, cursor, pages_done, items_seen, added, last_page_at, full_pass_completed_at,
  last_run_finished_at, error FROM ig_sync WHERE id = 1`;
const SET_ENABLED = 'UPDATE ig_sync SET enabled = ? WHERE id = 1';
const SET_ERROR = 'UPDATE ig_sync SET error = ? WHERE id = 1';
const FIRST_PASS = "UPDATE ig_sync SET mode = 'full' WHERE id = 1 AND mode IS NULL";
const BEGIN_INCREMENTAL = `UPDATE ig_sync SET mode = 'incremental', cursor = NULL, pages_done = 0, items_seen = 0, added = 0,
  last_run_finished_at = NULL, error = NULL WHERE id = 1`;
const PAGE_DONE = `UPDATE ig_sync SET cursor = ?, pages_done = pages_done + 1, items_seen = items_seen + ?, added = added + ?,
  last_page_at = ?, error = NULL WHERE id = 1`;
const RUN_DONE = `UPDATE ig_sync SET cursor = NULL, mode = 'incremental', last_run_finished_at = ?, error = ?,
  full_pass_completed_at = CASE WHEN ? = 1 THEN ? ELSE full_pass_completed_at END WHERE id = 1`;

const URL_SEGMENTS: Readonly<Record<PostKind, string>> = { post: 'p', reel: 'reel', tv: 'tv' };
const SHORTCODE = /^[A-Za-z0-9_-]{1,64}$/;
const HASHTAG = /#([\p{L}\p{M}\p{N}_]+)/gu;

/** A run is under way, or due to go on: the first full pass has not ended, or a later run began and has not ended. */
const isPending = (row: Row): boolean => row.full_pass_completed_at === null || row.last_run_finished_at === null;

/** A post the feed holds and the library does not, as an import would add it (saved when found, §10). */
function newPost(media: ParsedMedia, savedAt: number): ParsedPost {
  const caption = media.caption ?? '';
  const username = media.owner?.username ?? null;
  const tags = new Set<string>();
  for (const [, tag] of caption.matchAll(HASHTAG)) tags.add(tag.toLowerCase());
  return {
    shortcode: canonicalShortcode(media.code),
    shortcodeRaw: media.code,
    url: `https://www.instagram.com/${URL_SEGMENTS[media.kind]}/${media.code}/`,
    kind: media.kind,
    caption,
    ownerUsername: username,
    ownerName: media.owner?.fullName ?? null,
    ownerUrl: username === null ? null : `https://www.instagram.com/${username}/`,
    hashtags: [...tags],
    brandPartners: [],
    fbid: null,
    savedAt,
    raw: undefined, // no export item: raw_export stays empty
  };
}

/** The sync as the app shows it. A sync that stopped by itself (`halted`) is idle, its run still under way. */
function toStatus(row: Row, ig: InstagramStatus, halted: boolean): SyncStatus {
  const enabled = row.enabled === 1;
  let state: SyncStatus['state'] = 'idle';
  let waitingFor: SyncStatus['waitingFor'] = null;
  if (enabled && !halted && isPending(row)) {
    if (ig.pacer.pause !== null) waitingFor = 'paused';
    else if (!ig.bridge.connected) waitingFor = 'bridge';
    else if (ig.pacer.background.resetAt !== null) waitingFor = 'budget';
    state = waitingFor === null ? 'running' : 'waiting';
  }
  return {
    enabled,
    state,
    waitingFor,
    mode: row.mode,
    pagesDone: row.pages_done,
    itemsSeen: row.items_seen,
    added: row.added,
    lastPageAt: row.last_page_at,
    fullPassCompletedAt: row.full_pass_completed_at,
    lastRunFinishedAt: row.last_run_finished_at,
    error: row.error,
  };
}

/**
 * The sync. It runs while it is on, a run is under way, PostShelf Bridge is connected and Instagram is not paused, and it
 * looks again at each `instagram` event. One page at a time:
 * 1. a background-lane request at the stored cursor (P23), waiting its turn in the pacer;
 * 2. one transaction writes the page's posts: `applyMedia` for those the library has, `insertParsedPost` for the rest;
 * 3. the thumbnails of the page's posts that have none (4 downloads at a time; free, not paced);
 * 4. one transaction moves the cursor on and counts the page; `sync` and `cards` events go out.
 * No transaction is open across a request or a download. A hard stop or a pause ends the loop; Resume, PostShelf Bridge
 * connecting or a server start goes on from the stored cursor.
 *
 * Only a readable page that says no more follow (`more_available` false) ends the feed (P57). A failed attempt (no
 * proper answer, a page without `items` or a boolean `more_available`, a page that says more follow but names no
 * usable next cursor, or one whose next cursor points back to one already read in this run) is tried again. Two in a
 * row at one cursor make it stuck, and then the top page is asked while the stuck cursor stays stored (P46): if the
 * top answers, the run goes on from there in its own mode (P58), so a full pass reads on to the end of the feed (spec
 * §8.4) and an incremental run still ends after two pages with nothing new; if the top fails twice as well, the sync
 * stops at the stored cursor until PostShelf Bridge reconnects, Resume, Start or Sync now. A second stuck cursor in one run also stops the sync where it is, the pass still under way, and only Sync now
 * or Start wakes it, after a restart too (its stored reason says so): so a feed Instagram cannot page through is never
 * walked over and over by itself, and never recorded as read to its end. Waking it that way clears the reason.
 */
export function createSync(deps: SyncDeps): Sync {
  const { db, config, svc } = deps;
  const clock = deps.clock ?? systemClock;
  const closing = new AbortController();
  let closed = false;
  let running = false;
  // Stopped by itself: 'reconnect' wakes on PostShelf Bridge connecting, Resume, Start or Sync now; 'user' on Start or Sync now.
  // A 'user' stop is kept through a restart by its stored reason; a 'reconnect' one ends with the process.
  let halted: 'reconnect' | 'user' | null = null;
  let asking: AbortController | null = null; // the page request under way
  // This run, in memory: a restart only forgets that a cursor already failed once, or was already asked for.
  let attempts = 0;
  let attemptsAt: string | null | undefined; // the cursor the failed attempts in a row were at
  let startedOver = 0; // stuck cursors since the run began or the sync was last woken
  let fromTop = false; // asking the top page because the stored cursor is stuck; the cursor stays stored (P46)
  let emptyPages = 0;
  const asked = new Set<string>(); // cursors of the pages read since the run (or its start over) began; '' is the top

  const read = (): Row => {
    const row = db.prepare(SELECT).get() as Row | undefined;
    if (row === undefined) throw new Error('The sync row (ig_sync) is missing.');
    return row;
  };
  const freshRun = () => {
    attempts = 0;
    attemptsAt = undefined;
    startedOver = 0;
    fromTop = false;
    emptyPages = 0;
    asked.clear();
  };
  /** Something woke a sync that stopped by itself: it gets a new chance at a stuck cursor. The user's clears the reason. */
  const wake = (byUser: boolean) => {
    halted = null;
    startedOver = 0;
    fromTop = false;
    if (byUser) db.prepare(SET_ERROR).run(null);
  };

  const initial = svc.status();
  const stored = read();
  if (stored.error === STUCK_AGAIN) halted = 'user'; // stopped at a second stuck cursor before the restart
  let wasConnected = initial.bridge.connected;
  let wasPaused = initial.pacer.pause !== null;
  let lastSent = JSON.stringify(toStatus(stored, initial, halted !== null));

  /** Publishes the status when it differs from the last one published. */
  function publish(ig: InstagramStatus = svc.status()): void {
    if (closed) return;
    let status: SyncStatus;
    try {
      status = toStatus(read(), ig, halted !== null);
    } catch (err) {
      return console.error('Saved-posts sync: could not read its status to publish it:', err);
    }
    const text = JSON.stringify(status);
    if (text === lastSent) return;
    lastSent = text;
    svc.events.publish({ type: 'sync', data: status });
  }

  /** Whether the loop may run now; `ig` is Instagram's status when the caller has it already. */
  function canRun(ig?: InstagramStatus): boolean {
    if (closed || halted !== null) return false;
    const row = read();
    if (row.enabled !== 1 || !isPending(row)) return false;
    const { bridge, pacer } = ig ?? svc.status();
    return bridge.connected && pacer.pause === null;
  }

  /** Starts an incremental run when none is under way and one is due (or `now`, for Sync now). */
  function beginIncremental(now: boolean): void {
    const row = read();
    if (row.enabled !== 1 || isPending(row)) return;
    if (!now && row.last_run_finished_at !== null && clock.now() - row.last_run_finished_at < INCREMENTAL_AFTER_MS) return;
    db.prepare(BEGIN_INCREMENTAL).run();
    freshRun();
  }

  /** The sync stops by itself, with `words` for the user, until `wakesOn` happens. The stored cursor stays. */
  function halt(words: string, wakesOn: 'reconnect' | 'user'): void {
    halted = wakesOn;
    fromTop = false;
    db.prepare(SET_ERROR).run(words);
  }

  /**
   * The page asked at `cursor` was no proper answer (after the pacer's own retries) or pointed back. Two in a row make
   * the cursor stuck: the top page is asked next, with the stuck cursor still stored (P46); a stuck top, or a second
   * stuck cursor, stops the sync. Nothing here ever ends a run.
   */
  function failedAttempt(cursor: string | null): void {
    attempts = attemptsAt === cursor ? attempts + 1 : 1;
    attemptsAt = cursor;
    if (attempts < ATTEMPTS_PER_CURSOR) return;
    attempts = 0;
    attemptsAt = undefined;
    if (cursor === null) return halt(TOP_FAILED, 'reconnect');
    if (startedOver > 0) return halt(STUCK_AGAIN, 'user');
    startedOver += 1;
    fromTop = true;
    emptyPages = 0;
    asked.clear();
  }

  /**
   * A readable page that says more follow, but gives no way on: no usable next cursor (P57: a page cut short, or a
   * cursor Instagram wrote differently, must not end the feed), or one already read in this run (following it would
   * loop).
   */
  const noWayOn = (page: SavedFeedPage, cursor: string | null): boolean =>
    page.moreAvailable && (page.nextMaxId === null || page.nextMaxId === cursor || asked.has(page.nextMaxId));

  /** Writes one page's posts in one transaction. They are added oldest first, so the newest of a page lists first. */
  function savePage(page: SavedFeedPage, cursor: string | null, nowS: number): { applied: Applied[]; added: number } {
    const feedCursor = cursor ?? '';
    return withTransaction(db, () => {
      const applied = new Map<number, Applied>();
      let added = 0;
      for (const { media, savedAt } of [...page.items].reverse()) {
        if (!SHORTCODE.test(media.code)) continue;
        let hit = applyMedia(db, media, { feedCursor, now: nowS });
        if (hit === null) {
          insertParsedPost(db, newPost(media, savedAt ?? nowS), { importId: null, source: 'sync' });
          added += 1;
          hit = applyMedia(db, media, { feedCursor, now: nowS });
        }
        if (hit !== null) applied.set(hit.postId, { postId: hit.postId, media });
      }
      return { applied: [...applied.values()].reverse(), added };
    });
  }

  /**
   * Counts the page and moves the cursor on, in one transaction. A top page asked after a stuck cursor replaces that
   * cursor; the run keeps its mode (P58). True when the run ended with it: Instagram said the feed ends here (only then,
   * and only for a full pass, is a full pass recorded as done), or an incremental run found nothing new twice.
   */
  function finishPage(page: SavedFeedPage, cursor: string | null, mode: Row['mode'], added: number): boolean {
    asked.add(cursor ?? '');
    const endOfFeed = !page.moreAvailable;
    emptyPages = added === 0 ? emptyPages + 1 : 0;
    const ended = endOfFeed || (mode === 'incremental' && emptyPages >= EMPTY_PAGES_TO_END);
    const now = clock.now();
    withTransaction(db, () => {
      db.prepare(PAGE_DONE).run(ended ? null : page.nextMaxId, page.items.length, added, now);
      if (ended) db.prepare(RUN_DONE).run(now, null, endOfFeed && mode === 'full' ? 1 : 0, now);
    });
    fromTop = false;
    if (ended) freshRun();
    return ended;
  }

  function publishCards(applied: Applied[]): void {
    if (applied.length === 0 || closed) return;
    try {
      svc.events.publish({ type: 'cards', data: cardPatches(db, applied.map((a) => a.postId)) });
    } catch (err) {
      console.error('Saved-posts sync: could not publish the updated posts:', err);
    }
  }

  async function run(): Promise<void> {
    while (canRun()) {
      const row = read();
      const cursor = fromTop ? null : row.cursor;
      if (row.mode === null) db.prepare(FIRST_PASS).run();
      const mode = row.mode ?? 'full'; // starting over from the top keeps it (P58)
      const ask = new AbortController();
      asking = ask;
      let page: SavedFeedPage;
      try {
        page = await svc.api.savedFeedPage(cursor, 'background', ask.signal);
      } catch (err) {
        if (closed || ask.signal.aborted) return; // closed, or stopped by the user
        if (err instanceof IgRequestError) {
          failedAttempt(cursor);
          continue;
        }
        // Instagram stopped every request, or the user paused them: Resume goes on from the cursor.
        if (err instanceof IgHardStopError || (err instanceof IgUnavailableError && err.reason === 'paused')) return;
        throw err;
      } finally {
        if (asking === ask) asking = null;
      }
      if (closed) return;
      if (noWayOn(page, cursor)) {
        failedAttempt(cursor); // nothing of it is written: it is no answer the sync can go on from
        continue;
      }
      attempts = 0;
      attemptsAt = undefined;
      const nowS = Math.floor(clock.now() / 1000);
      const { applied, added } = savePage(page, cursor, nowS);
      // Instagram has answered, so only closing the app stops the downloads (they cost no request).
      const thumbs = { db, config, userAgent: svc.hub.state().userAgent };
      await saveThumbnails(thumbs, applied, { signal: closing.signal, now: nowS });
      if (closed) return;
      const ended = finishPage(page, cursor, mode, added);
      publish();
      publishCards(applied);
      if (ended) return;
    }
  }

  /** Something else went wrong (the database, say): the sync stops by itself and says so. */
  function fail(err: unknown): void {
    if (closed) return;
    halted = 'reconnect';
    const words = err instanceof IgUnavailableError ? err.message : STOPPED;
    if (!(err instanceof IgUnavailableError)) console.error('Saved-posts sync: stopped:', err);
    try {
      db.prepare(SET_ERROR).run(words);
    } catch (writeErr) {
      console.error('Saved-posts sync: could not record why it stopped:', writeErr);
    }
  }

  /** Runs the loop unless it runs already or cannot run now. When it ends, it looks again (a Start may be waiting). */
  function kick(ig?: InstagramStatus): void {
    if (running || !canRun(ig)) return;
    running = true;
    publish();
    void run()
      .catch(fail)
      .finally(() => {
        running = false;
        if (closed) return;
        try {
          publish();
          kick();
        } catch (err) {
          fail(err);
        }
      });
  }

  /** PostShelf Bridge connecting or Instagram resuming wakes a sync that stopped by itself; every change is a chance to run. */
  function onInstagram(ig: InstagramStatus): void {
    const connected = ig.bridge.connected && !wasConnected;
    const resumed = ig.pacer.pause === null && wasPaused;
    wasConnected = ig.bridge.connected;
    wasPaused = ig.pacer.pause !== null;
    if ((connected || resumed) && halted === 'reconnect') wake(false);
    if (connected) beginIncremental(false);
    kick(ig);
    publish(ig);
  }

  const unsubscribe = svc.events.subscribe((e) => {
    if (e.type !== 'instagram' || closed) return;
    try {
      onInstagram(e.data);
    } catch (err) {
      console.error("Saved-posts sync: could not follow Instagram's status:", err);
    }
  });
  kick(); // a server start: a run under way goes on once PostShelf Bridge connects

  return {
    start() {
      if (closed) return;
      db.prepare(SET_ENABLED).run(1);
      if (halted !== null) wake(true);
      beginIncremental(false);
      kick();
      publish();
    },
    stop() {
      if (closed) return;
      db.prepare(SET_ENABLED).run(0);
      asking?.abort();
      publish();
    },
    runNow() {
      if (closed) return;
      db.prepare(SET_ENABLED).run(1);
      if (halted !== null) wake(true);
      beginIncremental(true);
      kick();
      publish();
    },
    status: () => toStatus(read(), svc.status(), halted !== null),
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      closing.abort();
      asking?.abort();
    },
  };
}
