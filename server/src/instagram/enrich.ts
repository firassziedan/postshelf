import type { Database } from 'node:sqlite';
import type { CardPatch, Lane } from '../../../shared/instagram.ts';
import type { AppConfig } from '../config.ts';
import { withTransaction } from '../db/transaction.ts';
import type { ServerEvents } from '../http/events.ts';
import { canonicalShortcode } from '../import/instagramUrl.ts';
import { NotFoundError } from '../library/errors.ts';
import { cardsByIds } from '../library/query.ts';
import { nowSeconds } from '../library/util.ts';
import { buildSearchText } from '../text/normalize.ts';
import type { InstagramApi } from './api.ts';
import type { Clock } from './clock.ts';
import { IgRequestError, IgUnavailableError } from './errors.ts';
import type { SavedFeedPage } from './feed.ts';
import type { ParsedMedia } from './media.ts';
import { shortcodeToPk } from './shortcode.ts';
import { saveThumbnails } from './thumbs.ts';

// Enrichment: what Instagram says about a post, written into the library. It fills Instagram's columns (ids, media,
// privacy, links), and only fills the export's owner or caption where the export left them empty (P10). It never
// touches what the user owns: watched, the note, labels, folders, saved_at and removed_at.

type PostRow = {
  id: number;
  caption: string;
  owner_username: string | null;
  owner_name: string | null;
  owner_url: string | null;
  note: string;
};

const ENRICH = `UPDATE posts SET
    ig_pk = ?, media_type = ?, product_type = coalesce(?, product_type), taken_at = coalesce(?, taken_at),
    duration_s = coalesce(?, duration_s), width = coalesce(?, width), height = coalesce(?, height),
    carousel_count = coalesce(?, carousel_count), owner_is_private = coalesce(?, owner_is_private),
    media_json = ?, media_urls_expire_at = ?, enriched_at = ?, ig_status = 'ok', feed_cursor = coalesce(?, feed_cursor)
  WHERE id = ?`;
const FILL = 'UPDATE posts SET owner_username = ?, owner_name = ?, owner_url = ?, caption = ?, search_text = ? WHERE id = ?';

const isEmpty = (value: string | null): boolean => value === null || value === '';
/** The library's value, or Instagram's when the library has none. */
const fill = (current: string | null, found: string | null | undefined): string | null =>
  isEmpty(current) && found ? found : current;

/**
 * Writes one media object from Instagram into the post it describes, found by its canonical shortcode (so a post the
 * export gave a long code matches Instagram's short `code`). Returns null, writing nothing, when the library has no
 * such post. `feedCursor` is the saved-feed page the media came from (`''` for the first); without one the post keeps
 * the cursor it had. `now` is unix seconds. Joins the caller's transaction when there is one.
 */
export function applyMedia(
  db: Database,
  media: ParsedMedia,
  opts: { feedCursor?: string; now?: number } = {},
): { postId: number } | null {
  const now = opts.now ?? nowSeconds();
  const code = canonicalShortcode(media.code);
  const write = (): { postId: number } | null => {
    const post = db
      .prepare('SELECT id, caption, owner_username, owner_name, owner_url, note FROM posts WHERE shortcode = ?')
      .get(code) as PostRow | undefined;
    if (post === undefined) return null;
    const { owner } = media;
    const isPrivate = owner === null || owner.isPrivate === null ? null : Number(owner.isPrivate);
    db.prepare(ENRICH).run(
      shortcodeToPk(code), // a library shortcode, so it is made of the characters a shortcode may have
      media.mediaType,
      media.productType,
      media.takenAt,
      media.durationS,
      media.width,
      media.height,
      media.carouselCount,
      isPrivate,
      JSON.stringify(media.items),
      media.expiresAt,
      now,
      opts.feedCursor ?? null,
      post.id,
    );

    const username = fill(post.owner_username, owner?.username);
    const name = fill(post.owner_name, owner?.fullName);
    const caption = post.caption === '' && media.caption ? media.caption : post.caption;
    if (username !== post.owner_username || name !== post.owner_name || caption !== post.caption) {
      const url = username !== post.owner_username && isEmpty(post.owner_url) ? `https://www.instagram.com/${username}/` : post.owner_url;
      const hashtags = db
        .prepare('SELECT tag FROM post_hashtags WHERE post_id = ? ORDER BY rowid')
        .all(post.id)
        .map((r) => r.tag as string);
      const searchText = buildSearchText({ caption, ownerUsername: username, ownerName: name, hashtags, note: post.note });
      db.prepare(FILL).run(username, name, url, caption, searchText, post.id);
    }
    return { postId: post.id };
  };
  return db.isTransaction ? write() : withTransaction(db, write);
}

/** Instagram says the post is gone, or hidden from this account. `now` is unix seconds. */
export function markUnavailable(db: Database, postId: number, now: number = nowSeconds()): void {
  db.prepare("UPDATE posts SET ig_status = 'unavailable', enriched_at = ? WHERE id = ?").run(now, postId);
}

/** What changed on these posts' cards, for the `cards` event. */
export function cardPatches(db: Database, ids: readonly number[]): CardPatch[] {
  return cardsByIds(db, ids).map(({ id, thumbVersion, igStatus, isPrivate, mediaType }) => ({
    id,
    thumbVersion,
    igStatus,
    isPrivate,
    mediaType,
  }));
}

export type RefreshOptions = { lane: Lane; preferFeedPage?: boolean; signal?: AbortSignal };
export type RefreshResult = 'ok' | 'unavailable';

export type MediaRefresher = {
  /**
   * Asks Instagram about post `postId` again, through `lane`, and writes the answer and its thumbnail.
   * - With `preferFeedPage` and a known `feed_cursor`, one saved-feed request at that cursor refreshes every post on
   *   that page (about 50); when the post is not on it any more, or Instagram does not answer that page properly (a
   *   stale cursor, P45), its media info is asked for as well. A pause, a hard stop or a lane that cannot be used now
   *   ends the refresh there.
   * - Otherwise one media-info request for the post.
   * - Then the thumbnails are saved (from the CDN, not paced), the post's first, and one `cards` event names every
   *   post that changed.
   * - Concurrent calls for one post in one lane share one refresh (with the first caller's options); a call in the
   *   other lane gets its own, so playback never waits in the background lane behind a download (P44). A caller
   *   whose `signal` aborts gets `IgUnavailableError('cancelled')` at once. The Instagram request is given up (taken
   *   out of the queue, or aborted in flight) only when every caller left; once Instagram has answered, the answer is
   *   written, the thumbnails downloaded and the `cards` event published whoever is still waiting.
   * Rejects with `NotFoundError` for an unknown post, and with the pacer's errors when Instagram was not asked or did
   * not answer properly.
   */
  refreshMedia(postId: number, opts: RefreshOptions): Promise<RefreshResult>;
  /** Stops every refresh: nothing more is written or downloaded. */
  close(): void;
};

type RefresherDeps = {
  db: Database;
  config: AppConfig;
  api: InstagramApi;
  events: Pick<ServerEvents, 'publish'>;
  clock: Clock;
  /** The CDN user agent: the one PostShelf Bridge reported (null while it is not connected). */
  userAgent: () => string | null;
};

/** One refresh under way, and how many callers still wait for it (a caller without a signal never leaves). */
type Shared = { promise: Promise<RefreshResult>; stop: AbortController; waiting: number };
type Applied = { postId: number; media: ParsedMedia };

export function createMediaRefresher(deps: RefresherDeps): MediaRefresher {
  const { db, api, clock } = deps;
  const closing = new AbortController();
  // Refreshes under way, by post and lane (see sharedKey).
  const shared = new Map<string, Shared>();
  const sharedKey = (postId: number, lane: Lane) => `${postId}:${lane}`;
  const nowS = () => Math.floor(clock.now() / 1000);
  const stillOpen = () => {
    if (closing.signal.aborted) throw new IgUnavailableError('cancelled');
  };

  function publish(ids: Set<number>): void {
    if (ids.size === 0 || closing.signal.aborted) return;
    try {
      deps.events.publish({ type: 'cards', data: cardPatches(db, [...ids]) });
    } catch (err) {
      console.error('Instagram: could not publish the refreshed posts:', err);
    }
  }

  /**
   * The saved-feed page at `cursor`, or null when Instagram did not answer it properly (P45): a stale cursor, or an
   * unreadable page, says nothing about the post, which is then asked for alone. Every other refusal (paused, a hard
   * stop, the lane closed or out of budget) is the pacer's word on Instagram as a whole, and ends the refresh.
   */
  async function feedPage(cursor: string, lane: Lane, signal: AbortSignal): Promise<SavedFeedPage | null> {
    try {
      return await api.savedFeedPage(cursor === '' ? null : cursor, lane, signal);
    } catch (err) {
      if (err instanceof IgRequestError) return null;
      throw err;
    }
  }

  async function refresh(postId: number, opts: RefreshOptions, signal: AbortSignal): Promise<RefreshResult> {
    const post = db.prepare('SELECT shortcode, feed_cursor FROM posts WHERE id = ?').get(postId) as
      | { shortcode: string; feed_cursor: string | null }
      | undefined;
    if (post === undefined) throw new NotFoundError(`Post ${postId} not found`);
    const applied: Applied[] = [];
    const changed = new Set<number>();
    let result: RefreshResult | null = null;
    try {
      const cursor = post.feed_cursor;
      if (opts.preferFeedPage && cursor !== null) {
        const page = await feedPage(cursor, opts.lane, signal);
        stillOpen();
        if (page !== null) {
          const now = nowS();
          withTransaction(db, () => {
            for (const { media } of page.items) {
              const hit = applyMedia(db, media, { feedCursor: cursor, now });
              if (hit !== null) applied.push({ postId: hit.postId, media });
            }
          });
          for (const { postId: id } of applied) changed.add(id);
          if (changed.has(postId)) result = 'ok';
        }
      }
      if (result === null) {
        const answer = await api.mediaInfo(post.shortcode, opts.lane, signal);
        stillOpen();
        if (answer === 'unavailable') {
          markUnavailable(db, postId, nowS());
          changed.add(postId);
          result = 'unavailable';
        } else {
          const hit = applyMedia(db, answer, { now: nowS() });
          if (hit !== null) {
            applied.push({ postId: hit.postId, media: answer });
            changed.add(hit.postId);
          }
          if (hit?.postId !== postId) throw new IgRequestError('unexpected_media');
          result = 'ok';
        }
      }
      return result;
    } finally {
      // Whatever Instagram did answer gets its thumbnails, even if every caller has left meanwhile or a later request
      // failed: the CDN costs no Instagram request, and a post left without one would spend another request when it is
      // next opened. Only closing the app stops them. (saveThumbnails never rejects.)
      if (applied.length > 0 && !closing.signal.aborted) {
        const first = applied.filter((a) => a.postId === postId);
        const rest = applied.filter((a) => a.postId !== postId);
        const thumbs = { db, config: deps.config, userAgent: deps.userAgent() };
        await saveThumbnails(thumbs, [...first, ...rest], { signal: closing.signal, now: nowS() });
      }
      publish(changed);
    }
  }

  /** The shared refresh, as one caller sees it: it leaves on its own signal, and the last to leave stops the refresh. */
  function follow(entry: Shared, signal: AbortSignal | undefined): Promise<RefreshResult> {
    entry.waiting += 1;
    if (signal === undefined) return entry.promise;
    return new Promise<RefreshResult>((resolve, reject) => {
      const leave = () => {
        entry.waiting -= 1;
        if (entry.waiting === 0) entry.stop.abort();
        reject(new IgUnavailableError('cancelled'));
      };
      signal.addEventListener('abort', leave, { once: true });
      void entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }

  return {
    refreshMedia(postId, opts) {
      if (closing.signal.aborted || opts.signal?.aborted) return Promise.reject(new IgUnavailableError('cancelled'));
      const key = sharedKey(postId, opts.lane);
      let entry = shared.get(key);
      if (entry === undefined || entry.stop.signal.aborted) {
        const stop = new AbortController();
        const created: Shared = { stop, waiting: 0, promise: refresh(postId, opts, AbortSignal.any([stop.signal, closing.signal])) };
        created.promise = created.promise.finally(() => {
          if (shared.get(key) === created) shared.delete(key);
        });
        // Every caller handles the outcome itself; a refresh they all left must not count as an unhandled rejection.
        created.promise.catch(() => {});
        shared.set(key, created);
        entry = created;
      }
      return follow(entry, opts.signal);
    },
    close() {
      closing.abort();
      shared.clear();
    },
  };
}
