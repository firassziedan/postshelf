import type { Database } from 'node:sqlite';
import { Readable } from 'node:stream';
import type { Playback, PlaybackItem } from '../../../shared/instagram.ts';
import { downloadedFiles, MISSING_FILES_MESSAGE } from '../downloads/files.ts';
import { NotFoundError } from '../library/errors.ts';
import { CdnError, cdnFetch } from './cdn.ts';
import type { RefreshResult } from './enrich.ts';
import { IgHardStopError, IgUnavailableError } from './errors.ts';
import type { MediaItem } from './media.ts';
import type { InstagramService } from './service.ts';

// Playing a post in the app's own player: how it plays (getPlayback), from its download on disk when it has one, and
// otherwise through the stream proxy that serves its slides from Instagram's CDN through the server (openMediaStream).
// The proxy writes nothing to disk.

/**
 * Links that expire within this many seconds are refreshed before the post plays, so a video does not stop half-way.
 * The CDN's links last about 32–36 h for videos and 104–108 h for pictures (spec §11).
 */
export const REFRESH_MARGIN_S = 600;
/** What the player says about a post Instagram no longer shows. */
export const UNAVAILABLE_MESSAGE = 'Not available on Instagram';

/**
 * What getPlayback needs of the app: the library and the media folder, and Instagram's refresh, clock, status and
 * events. `onDownloadsChanged` hears of a download it marked failed (its files went away), for the queue's status.
 */
export type PlaybackService = { db: Database; mediaDir: string; onDownloadsChanged?: () => void } & Pick<
  InstagramService,
  'refreshMedia' | 'clock' | 'status' | 'events'
>;
export type PlaybackOptions = {
  /** Refresh through the post's saved-feed page (about 50 posts in one request) when its cursor is known. */
  preferFeedPage?: boolean;
  /** The caller left: the refresh is given up (see refreshMedia). */
  signal?: AbortSignal;
};

type PostMedia = {
  ig_status: string;
  media_json: string | null;
  media_urls_expire_at: number | null;
  enriched_at: number | null;
  thumb_path: string | null;
  download_state: string;
  download_dir: string | null;
};
const POST_MEDIA = `SELECT ig_status, media_json, media_urls_expire_at, enriched_at, thumb_path, download_state, download_dir
  FROM posts WHERE id = ?`;

function readPost(db: Database, postId: number): PostMedia {
  const row = db.prepare(POST_MEDIA).get(postId) as PostMedia | undefined;
  if (row === undefined) throw new NotFoundError(`Post ${postId} not found`);
  return row;
}

const isItem = (value: unknown): value is MediaItem => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.type === 'image' || v.type === 'video') &&
    typeof v.width === 'number' &&
    typeof v.height === 'number' &&
    typeof v.imageUrl === 'string' &&
    (v.videoUrl === null || typeof v.videoUrl === 'string')
  );
};

/** The slides `media_json` holds (P9); none when it is empty or unreadable. */
export function storedItems(json: string | null): MediaItem[] {
  if (json === null) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every(isItem) ? parsed : [];
  } catch {
    return [];
  }
}

/** A slide plays as a video only when Instagram gave it a video link. */
export const isVideo = (item: MediaItem): item is MediaItem & { videoUrl: string } => item.type === 'video' && item.videoUrl !== null;

/** Slide `n` (from 1) of post `postId`, at the app's own URLs. */
const playbackItem = (postId: number, n: number, item: MediaItem): PlaybackItem => ({
  type: isVideo(item) ? 'video' : 'image',
  src: `/api/posts/${postId}/stream/${n}`,
  poster: isVideo(item) ? `/api/posts/${postId}/poster/${n}` : null,
  width: item.width,
  height: item.height,
});

const UNAVAILABLE: Playback = { source: 'unavailable', message: UNAVAILABLE_MESSAGE };

/** The embed, and why: what the refresh rejected with. An unknown post stays an error (the route's 404). */
function embedFor(err: unknown, svc: PlaybackService): Playback {
  if (err instanceof NotFoundError) throw err;
  if (err instanceof IgUnavailableError) {
    // A pause the pacer already holds refuses with no words of its own: they are the pause's.
    if (err.reason === 'paused')
      return { source: 'embed', reason: 'paused', message: svc.status().pacer.pause?.reason ?? '', retryAt: null };
    if (err.reason !== 'cancelled') return { source: 'embed', reason: err.reason, message: '', retryAt: err.retryAt };
  }
  if (err instanceof IgHardStopError) return { source: 'embed', reason: 'paused', message: err.reason, retryAt: null };
  const message = err instanceof Error ? err.message : 'Something went wrong.';
  return { source: 'embed', reason: 'error', message, retryAt: null };
}

const MARK_MISSING = `UPDATE posts SET download_state = 'failed', download_error = ?, download_dir = NULL, download_bytes = NULL,
  downloaded_at = NULL WHERE id = ? AND download_state = 'done'`;

/**
 * A finished download plays from its files on disk (`/api/posts/:id/file/:n`), a video with the thumbnail as its
 * poster; the sizes are the slides' in `media_json` when it still describes the same slides. Null when the post is not
 * downloaded, or its files can't be played now, and then it plays like any other post:
 * - files gone from a media folder that is there (`missing`): it is marked failed, saying so, and forgets the folder;
 * - files that can't be read (`unreadable`: an unplugged disk, EACCES): it stays done, folder and all, for when the
 *   disk is back. The one copy a download keeps is never forgotten for a read that failed.
 */
async function fromDisk(svc: PlaybackService, postId: number, post: PostMedia): Promise<Playback | null> {
  if (post.download_state !== 'done') return null;
  const files = await downloadedFiles(svc.mediaDir, post.download_dir);
  if (files === 'unreadable') return null;
  if (files === 'missing') {
    if (svc.db.prepare(MARK_MISSING).run(MISSING_FILES_MESSAGE, postId).changes > 0) {
      svc.events.publish({ type: 'cards', data: [{ id: postId, downloadState: 'failed' }] });
      svc.onDownloadsChanged?.();
    }
    return null;
  }
  const slides = storedItems(post.media_json);
  const sizes = slides.length === files.length ? slides : [];
  const thumb =
    post.thumb_path !== null && post.enriched_at !== null
      ? `/api/posts/${postId}/thumb?v=${post.enriched_at}`
      : null;
  const items = files.map((name, i): PlaybackItem => {
    const video = name.endsWith('.mp4');
    const n = Number(name.slice(0, name.indexOf('.')));
    return { type: video ? 'video' : 'image', src: `/api/posts/${postId}/file/${n}`, poster: video ? thumb : null, width: sizes[i]?.width ?? 0, height: sizes[i]?.height ?? 0 };
  });
  return { source: 'file', items };
}

/**
 * How post `postId` plays now. A downloaded post plays from disk first, whatever Instagram now says of it (spec §8.3:
 * downloaded posts keep playing). Otherwise a post Instagram no longer shows is `unavailable`, whatever links it kept.
 * Links that stay good for more than `REFRESH_MARGIN_S` play at once, with no Instagram request. Otherwise the post is
 * refreshed once through the interactive lane (open only while the user is active), and plays with the new links.
 * When Instagram cannot be asked, or asking fails, it is the embed with the reason (see `Playback`). Rejects with
 * `NotFoundError` for an unknown post.
 */
export async function getPlayback(svc: PlaybackService, postId: number, opts: PlaybackOptions = {}): Promise<Playback> {
  let post = readPost(svc.db, postId);
  const local = await fromDisk(svc, postId, post);
  if (local !== null) return local;
  if (post.ig_status === 'unavailable') return UNAVAILABLE;
  let items = storedItems(post.media_json);
  const nowS = Math.floor(svc.clock.now() / 1000);
  const fresh = post.media_urls_expire_at !== null && post.media_urls_expire_at - nowS > REFRESH_MARGIN_S;
  if (!fresh || items.length === 0) {
    try {
      const result = await svc.refreshMedia(postId, {
        lane: 'interactive',
        preferFeedPage: opts.preferFeedPage,
        signal: opts.signal,
      });
      if (result === 'unavailable') return UNAVAILABLE;
    } catch (err) {
      return embedFor(err, svc);
    }
    post = readPost(svc.db, postId);
    items = storedItems(post.media_json);
  }
  if (items.length === 0)
    return { source: 'embed', reason: 'error', message: 'Instagram sent no photo or video for this post.', retryAt: null };
  return { source: 'stream', items: items.map((item, i) => playbackItem(postId, i + 1, item)) };
}

// ------------------------------------------------------------------------------------------------------------------
// The stream proxy
// ------------------------------------------------------------------------------------------------------------------

/**
 * With no bytes from the CDN for this long, the stream is given up and the browser asks again for what it still needs.
 * There is no overall deadline: a long video streams for minutes.
 */
export const STREAM_IDLE_MS = 30_000;
/**
 * A post refreshed this recently (seconds) is not refreshed again when the CDN refuses its link: Instagram has only
 * just handed that link out, and asking again would get the same.
 */
export const STREAM_REFRESH_COOLDOWN_S = 60;
/** What the CDN answers for a link that has expired (or was withdrawn). */
const EXPIRED_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);
/** The answers passed on to the browser: the whole file, a range, or a range past the end. */
const PASSED_STATUSES: ReadonlySet<number> = new Set([200, 206, 416]);
const PASSED_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'] as const;
/** A `Range` header as a media element sends it: one or more byte ranges. Anything else is not passed on. */
const RANGE = /^bytes=\d*-\d*(?:,\s*\d*-\d*){0,9}$/;
/**
 * The only bodies the app serves from the CDN (P50): raster pictures and MP4 video. Never a page or an SVG, which
 * would run in the app's origin, nor anything else the player has no use for.
 */
const MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'video/mp4',
]);
/** A `content-type`'s media type, without its parameters, in lower case. */
const mediaType = (header: string | null): string => (header ?? '').split(';')[0].trim().toLowerCase();

/** Which link of a slide: `media` is its video (or its picture when it has none), `poster` its picture. */
export type MediaPart = 'media' | 'poster';

/** The CDN did not give the slide, and the browser gets a 502. */
export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export type StreamDeps = Pick<PlaybackService, 'db' | 'refreshMedia' | 'clock'> & {
  /** The Chrome user agent PostShelf Bridge reported, or null while it is not connected. */
  userAgent: () => string | null;
  testOrigin: string | null;
};

export type StreamOptions = {
  /** The browser's `Range` header. */
  range?: string;
  /** The browser left: the CDN request is aborted, before or during the body. */
  signal: AbortSignal;
  /** `STREAM_IDLE_MS` unless a test needs it shorter. */
  idleMs?: number;
};

/** What to answer the browser: the CDN's status and headers (plus `no-store`), and its body as it arrives. */
export type StreamAnswer = { status: number; headers: Record<string, string>; body: Readable | null };

/**
 * Slide `n`'s link, with when the post was last refreshed. NotFoundError for an unknown post or slide, and for a post
 * Instagram no longer shows (P49): its kept links are never asked for, and it is never refreshed for them.
 */
function slideLink(db: Database, postId: number, n: number, part: MediaPart): { url: string; refreshedAt: number | null } {
  const post = readPost(db, postId);
  if (post.ig_status === 'unavailable') throw new NotFoundError(`Post ${postId} is not available on Instagram`);
  const item = storedItems(post.media_json)[n - 1];
  if (item === undefined) throw new NotFoundError(`Post ${postId} has no slide ${n}`);
  return { url: part === 'media' && isVideo(item) ? item.videoUrl : item.imageUrl, refreshedAt: post.enriched_at };
}

/**
 * The body, given up once no bytes have come for `idleMs`: the CDN request is aborted through `stop`. So it is when
 * the stream is destroyed before its end, even before it was first read.
 */
function relay(body: ReadableStream<Uint8Array>, stop: AbortController, idleMs: number): Readable {
  async function* chunks(): AsyncGenerator<Uint8Array> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(new CdnError('timeout', 'The CDN stopped sending the media.')), idleMs);
      timer.unref();
    };
    arm();
    try {
      for await (const chunk of body) {
        arm();
        yield chunk;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  const stream = Readable.from(chunks(), { objectMode: false });
  stream.once('close', () => stop.abort()); // after the end there is nothing left to abort
  return stream;
}

/**
 * Slide `n` (from 1) of post `postId` from Instagram's CDN, for the browser: the video (or the picture of a photo)
 * for `media`, the picture for `poster`.
 * - A post Instagram no longer shows is a NotFoundError at once, with no CDN request and no refresh (P49).
 * - The link must pass the CDN allow-list, on every redirect too (see cdnFetch); no cookie is sent. `Range` is passed
 *   on, and the CDN's 200, 206 or 416 comes back with its type, length and range headers, never cached. Only raster
 *   pictures and MP4 video are passed on (P50).
 * - A 403, 404 or 410 means the link expired: the post is refreshed once through the interactive lane and the new link
 *   asked once more. Not when another request has meanwhile put a new link in (that one is just tried), nor when the
 *   post was refreshed under `STREAM_REFRESH_COOLDOWN_S` ago.
 * - The body streams as it arrives (nothing is written to disk). The CDN request is aborted when `signal` aborts (the
 *   browser left) or when no bytes came for `idleMs`.
 * Rejects with `UpstreamError` when the CDN did not give the slide (a refused link, an error, an answer of another
 * type, a refresh that could not be made), and `NotFoundError` for an unknown or unavailable post, or an unknown slide.
 */
export async function openMediaStream(
  deps: StreamDeps,
  postId: number,
  n: number,
  part: MediaPart,
  opts: StreamOptions,
): Promise<StreamAnswer> {
  const stop = new AbortController();
  const signal = AbortSignal.any([opts.signal, stop.signal]);
  const range = opts.range !== undefined && RANGE.test(opts.range) ? opts.range : undefined;
  const fetchLink = async (url: string): Promise<Response> => {
    try {
      return await cdnFetch(url, { userAgent: deps.userAgent(), range, signal, testOrigin: deps.testOrigin });
    } catch (err) {
      if (opts.signal.aborted) throw new UpstreamError('The browser gave up the request.');
      throw new UpstreamError(err instanceof CdnError ? err.message : 'The CDN could not be reached.');
    }
  };
  const drop = (res: Response) => res.body?.cancel().catch(() => {});

  const first = slideLink(deps.db, postId, n, part);
  let res = await fetchLink(first.url);
  if (EXPIRED_STATUSES.has(res.status)) {
    await drop(res);
    let next = slideLink(deps.db, postId, n, part);
    if (next.url === first.url) {
      const nowS = Math.floor(deps.clock.now() / 1000);
      if (next.refreshedAt !== null && nowS - next.refreshedAt < STREAM_REFRESH_COOLDOWN_S)
        throw new UpstreamError(`The CDN refused a link Instagram has only just given (${res.status}).`);
      let result: RefreshResult;
      try {
        result = await deps.refreshMedia(postId, { lane: 'interactive', signal: opts.signal });
      } catch (err) {
        if (err instanceof NotFoundError) throw err;
        throw new UpstreamError(err instanceof Error ? err.message : 'The link could not be refreshed.');
      }
      if (result === 'unavailable') throw new UpstreamError(UNAVAILABLE_MESSAGE);
      next = slideLink(deps.db, postId, n, part);
    }
    res = await fetchLink(next.url);
    if (EXPIRED_STATUSES.has(res.status)) {
      await drop(res);
      throw new UpstreamError(`The CDN refused the post's new link too (${res.status}).`);
    }
  }
  const type = mediaType(res.headers.get('content-type'));
  if (!PASSED_STATUSES.has(res.status) || (res.status !== 416 && !MEDIA_TYPES.has(type))) {
    await drop(res);
    throw new UpstreamError(res.ok ? 'The CDN did not answer with a picture or an MP4 video.' : `The CDN answered ${res.status}.`);
  }
  const headers: Record<string, string> = { 'cache-control': 'no-store' };
  for (const name of PASSED_HEADERS) {
    const value = res.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  if (res.body === null || res.status === 416) {
    await drop(res);
    delete headers['content-length']; // the browser gets no body, whatever the CDN's had
    return { status: res.status, headers, body: null };
  }
  return { status: res.status, headers, body: relay(res.body, stop, opts.idleMs ?? STREAM_IDLE_MS) };
}
