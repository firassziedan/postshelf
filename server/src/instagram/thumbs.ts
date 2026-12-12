import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import type { AppConfig } from '../config.ts';
import { nowSeconds } from '../library/util.ts';
import { CdnError, saveCdnFile } from './cdn.ts';
import type { ParsedMedia } from './media.ts';

// Thumbnails: one small image per post, downloaded from Instagram's CDN (never through the pacer: the CDN is not
// Instagram's API) into the data dir's thumbs folder as <shortcode>.jpg, and served by GET /api/posts/:id/thumb.

/** The largest thumbnail accepted; Instagram's are about 30–40 KB. */
export const THUMB_MAX_BYTES = 2 * 1024 * 1024;
/** How long one thumbnail download may take in all, headers and body: a stalled CDN answer must not hang a refresh. */
export const THUMB_TIMEOUT_MS = 30_000;
/** Thumbnail downloads that run at once. */
export const THUMB_CONCURRENCY = 4;
/** The shortcodes a thumbnail file may be named after (the route checks the post's against the same pattern). */
export const THUMB_SHORTCODE = /^[A-Za-z0-9_-]{1,64}$/;

/** The thumbnail's file name inside `thumbsDir`, which is what `posts.thumb_path` holds. */
export const thumbFileName = (shortcode: string): string => `${shortcode}.jpg`;

export type ThumbDeps = {
  db: Database;
  config: AppConfig;
  /** The Chrome user agent PostShelf Bridge reported, or null while it is not connected. */
  userAgent: string | null;
};
export type ThumbOptions = {
  signal?: AbortSignal;
  /** `THUMB_TIMEOUT_MS` unless a test needs it shorter. */
  timeoutMs?: number;
  /** The time the new version is at least (unix seconds); now by default. */
  now?: number;
};

// Downloads under way, by file: a second call for the same file waits for the first one instead of writing into the
// same `.partial`.
const inFlight = new Map<string, Promise<boolean>>();

/**
 * Saves the thumbnail of post `postId` from `media.thumbUrl`, unless the post already has one on disk. The download
 * has an overall deadline, goes to `<file>.partial` first and is renamed only once whole, so a failure leaves no file
 * behind. Then `thumb_path` is set and `enriched_at` bumped, which gives the card a new `thumbVersion` (the cache key
 * of the image's URL). Resolves true when a file was saved, false when there was nothing to do (it is there already,
 * there is no link, or the post is gone), and rejects when the download failed (a `CdnError`, or the abort).
 */
export function saveThumbnail(deps: ThumbDeps, postId: number, media: ParsedMedia, opts: ThumbOptions = {}): Promise<boolean> {
  const { db, config } = deps;
  const post = db.prepare('SELECT shortcode, thumb_path FROM posts WHERE id = ?').get(postId) as
    | { shortcode: string; thumb_path: string | null }
    | undefined;
  const url = media.thumbUrl;
  if (post === undefined || url === null || !THUMB_SHORTCODE.test(post.shortcode)) return Promise.resolve(false);
  if (post.thumb_path !== null && existsSync(join(config.thumbsDir, post.thumb_path))) return Promise.resolve(false);

  const name = thumbFileName(post.shortcode);
  const dest = join(config.thumbsDir, name);
  const running = inFlight.get(dest);
  if (running !== undefined) return running;

  const download = (async () => {
    const deadline = AbortSignal.timeout(opts.timeoutMs ?? THUMB_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    const { bytes } = await saveCdnFile(url, dest, {
      userAgent: deps.userAgent,
      testOrigin: config.testCdnOrigin,
      signal,
      maxBytes: THUMB_MAX_BYTES,
      expect: 'image',
    });
    if (bytes === 0) {
      await rm(dest, { force: true });
      throw new CdnError('type', 'The CDN sent an empty image.', 200);
    }
    db.prepare('UPDATE posts SET thumb_path = ?, enriched_at = max(?, coalesce(enriched_at, 0) + 1) WHERE id = ?').run(
      name,
      opts.now ?? nowSeconds(),
      postId,
    );
    return true;
  })().finally(() => inFlight.delete(dest));
  inFlight.set(dest, download);
  return download;
}

/**
 * Saves the thumbnails of several posts, at most `concurrency` downloads at a time, in the order given. A download
 * that fails is reported in the log (its reason, never the link) and the others go on. Resolves with the ids of the
 * posts that got a new thumbnail. An abort stops what has not started and is not reported.
 */
export async function saveThumbnails(
  deps: ThumbDeps,
  list: readonly { postId: number; media: ParsedMedia }[],
  opts: ThumbOptions & { concurrency?: number } = {},
): Promise<number[]> {
  const saved: number[] = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length && !opts.signal?.aborted) {
      const { postId, media } = list[next++];
      try {
        if (await saveThumbnail(deps, postId, media, opts)) saved.push(postId);
      } catch (err) {
        if (!opts.signal?.aborted)
          console.error(`Thumbnails: post ${postId} has none yet: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  const workers = Math.max(1, Math.min(opts.concurrency ?? THUMB_CONCURRENCY, list.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return saved;
}
