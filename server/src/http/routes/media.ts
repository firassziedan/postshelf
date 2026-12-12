import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import type { AuthService } from '../../auth/service.ts';
import type { AppConfig } from '../../config.ts';
import { itemPath, MEDIA_UNREADABLE_MESSAGE } from '../../downloads/files.ts';
import type { DownloadQueue } from '../../downloads/queue.ts';
import { IgHardStopError, IgRequestError, IgUnavailableError } from '../../instagram/errors.ts';
import type { IgUnavailableReason } from '../../instagram/errors.ts';
import { getPlayback, openMediaStream, UpstreamError } from '../../instagram/playback.ts';
import type { MediaPart, PlaybackService, StreamDeps } from '../../instagram/playback.ts';
import type { InstagramService } from '../../instagram/service.ts';
import { THUMB_SHORTCODE, thumbFileName } from '../../instagram/thumbs.ts';
import { NotFoundError } from '../../library/errors.ts';
import { getPost } from '../../library/posts.ts';
import type { ApiError } from '../errors.ts';
import { idParam } from '../params.ts';
import { mayStore } from '../security.ts';

/** A thumbnail's URL carries its version (`?v=`), so a copy is good for as long as the browser keeps it. */
const THUMB_CACHE = 'private, max-age=31536000, immutable';

/** Why Instagram was not asked, in the words the rest of the app uses for Instagram's state. */
const NOT_ASKED: Readonly<Record<IgUnavailableReason, string>> = {
  not_connected: 'PostShelf Bridge is not connected.',
  idle: 'Waiting on Instagram…',
  budget: "Waiting on Instagram (today's budget is used up).",
  paused: 'Instagram is paused.',
  rate_limited: 'Instagram asked to slow down.',
  cancelled: 'The request to Instagram was cancelled.',
};

/** 409: Instagram was not asked now. `reason` and `retryAt` (epoch ms, or null) are the pacer's. */
type NotAsked = ApiError & { reason: IgUnavailableReason; retryAt: number | null };

type Deps = {
  db: Database;
  config: AppConfig;
  instagram: InstagramService;
  downloads: Pick<DownloadQueue, 'wake'>;
  auth: Pick<AuthService, 'isEnabled'>;
};
type SlideRequest = FastifyRequest<{ Params: { id: string; n: string } }>;

/**
 * The one byte range a `Range` header asks of a file of `size` bytes (`bytes=0-99`, `bytes=100-`, `bytes=-10`), or
 * `unsatisfiable` when it starts past the end. Null for no header, or one this server does not read (several ranges,
 * another unit): the whole file is sent then.
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    return suffix === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start >= size || start > end ? 'unsatisfiable' : { start, end };
}

/**
 * A signal that aborts when the browser goes away before the answer is complete. `release` stops listening; an answer
 * that streams a body keeps listening until the connection closes.
 */
function abortOnClose(reply: FastifyReply): { signal: AbortSignal; release(): void } {
  const gone = new AbortController();
  const onClose = () => {
    if (!reply.raw.writableFinished) gone.abort();
  };
  reply.raw.once('close', onClose);
  return { signal: gone.signal, release: () => reply.raw.off('close', onClose) };
}

/**
 * Media: a post's on-demand enrichment, how it plays, its slides through the stream proxy or from its download on disk,
 * and the saved thumbnails.
 */
export function mediaRoutes(app: FastifyInstance, { db, config, instagram, downloads, auth }: Deps): void {
  const { refreshMedia, clock, status, events } = instagram;
  const onDownloadsChanged = () => void downloads.wake();
  const playback: PlaybackService = { db, mediaDir: config.mediaDir, refreshMedia, clock, status, events, onDownloadsChanged };
  const stream: StreamDeps = { db, refreshMedia, clock, userAgent: () => instagram.hub.state().userAgent, testOrigin: config.testCdnOrigin };

  // Opening a post asks Instagram about it through the interactive lane (open only while the user is active), and
  // answers the post as it is afterwards. A caller that goes away gives up its share of the request.
  app.post<{ Params: { id: string } }>('/api/posts/:id/enrich', async (req, reply) => {
    const id = idParam(req.params.id, 'Post id');
    const gone = abortOnClose(reply);
    try {
      await instagram.refreshMedia(id, { lane: 'interactive', signal: gone.signal });
    } catch (err) {
      if (err instanceof IgUnavailableError) {
        const body: NotAsked = { error: NOT_ASKED[err.reason], code: 'IG_UNAVAILABLE', reason: err.reason, retryAt: err.retryAt };
        return reply.code(409).send(body);
      }
      if (err instanceof IgHardStopError) return reply.code(409).send({ error: err.reason, code: 'IG_PAUSED' } satisfies ApiError);
      if (err instanceof IgRequestError) return reply.code(502).send({ error: err.message, code: 'IG_ERROR' } satisfies ApiError);
      throw err;
    } finally {
      gone.release();
    }
    const post = getPost(db, id);
    if (!post) throw new NotFoundError(`Post ${id} not found`);
    return post;
  });

  // How the post plays (see getPlayback): `feed=1` refreshes it through its saved-feed page when it needs fresh links.
  // A caller that goes away gives up its share of the refresh.
  app.get<{ Params: { id: string }; Querystring: { feed?: string } }>('/api/posts/:id/playback', async (req, reply) => {
    const id = idParam(req.params.id, 'Post id');
    const gone = abortOnClose(reply);
    try {
      return await getPlayback(playback, id, { preferFeedPage: req.query.feed === '1', signal: gone.signal });
    } finally {
      gone.release();
    }
  });

  // Slide n of a post from Instagram's CDN, through the server (see openMediaStream): the video, or the picture of a
  // photo, and a video's poster. A 502 when the CDN does not give it.
  const slide = (part: MediaPart) => async (req: SlideRequest, reply: FastifyReply) => {
    const id = idParam(req.params.id, 'Post id');
    const n = idParam(req.params.n, 'Slide number');
    const gone = abortOnClose(reply); // kept until the body is sent: leaving mid-video aborts the CDN request
    try {
      const answer = await openMediaStream(stream, id, n, part, { range: req.headers.range, signal: gone.signal });
      reply.code(answer.status).headers(answer.headers);
      return reply.send(answer.body ?? '');
    } catch (err) {
      gone.release();
      if (err instanceof UpstreamError) return reply.code(502).send({ error: err.message, code: 'UPSTREAM' } satisfies ApiError);
      throw err;
    }
  };
  // GET only: Fastify's own HEAD would read the whole file from the CDN to throw it away.
  app.get('/api/posts/:id/stream/:n', { exposeHeadRoute: false }, slide('media'));
  app.get('/api/posts/:id/poster/:n', { exposeHeadRoute: false }, slide('poster'));

  // Item n of a downloaded post, from disk, with byte ranges for seeking. It is served whatever Instagram now says of
  // the post: a download keeps playing after Instagram removed it. Only a finished download is. While its files can't
  // be read (the disk is unplugged, say), a 503 says so: they may come back.
  app.get<{ Params: { id: string; n: string } }>('/api/posts/:id/file/:n', async (req, reply) => {
    const id = idParam(req.params.id, 'Post id');
    const n = idParam(req.params.n, 'Item number');
    const post = db.prepare('SELECT download_state AS state, download_dir AS dir FROM posts WHERE id = ?').get(id) as
      | { state: string; dir: string | null }
      | undefined;
    if (post === undefined) throw new NotFoundError(`Post ${id} not found`);
    const file = post.state === 'done' && post.dir !== null ? await itemPath(config.mediaDir, post.dir, n) : 'missing';
    if (file === 'unreadable')
      return reply.code(503).send({ error: MEDIA_UNREADABLE_MESSAGE, code: 'MEDIA_UNREADABLE' } satisfies ApiError);
    if (file === 'missing') throw new NotFoundError(`Post ${id} has no downloaded item ${n}`);
    const range = byteRange(req.headers.range, file.size);
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'no-store');
    if (range === 'unsatisfiable') return reply.code(416).header('content-range', `bytes */${file.size}`).send();
    reply.header('content-type', file.contentType);
    if (range === null) return reply.header('content-length', file.size).send(createReadStream(file.path));
    reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${file.size}`);
    reply.header('content-length', range.end - range.start + 1);
    return reply.send(createReadStream(file.path, { start: range.start, end: range.end }));
  });

  // A post's saved thumbnail, by its library id (A19a): a URL the page loaded can outlive a lock where no script clears
  // it (Chrome's Largest Contentful Paint entries keep it), so it names nothing of Instagram's. Only a shortcode a
  // thumbnail can be named after names a file: never a path out of the thumbs folder.
  app.get<{ Params: { id: string } }>('/api/posts/:id/thumb', async (req, reply) => {
    const id = idParam(req.params.id, 'Post id');
    const post = db.prepare('SELECT shortcode FROM posts WHERE id = ?').get(id) as { shortcode: string } | undefined;
    if (post === undefined) throw new NotFoundError(`Post ${id} not found`);
    const path = join(config.thumbsDir, thumbFileName(post.shortcode));
    const file = THUMB_SHORTCODE.test(post.shortcode) ? await stat(path).catch(() => null) : null;
    if (file === null || !file.isFile()) throw new NotFoundError(`Post ${id} has no thumbnail`);
    // While the lock is on, the browser keeps no copy: a stored one could be read without a request, on a page that has
    // locked since (A12c). So there is no ETag and no 304 either; the picture is sent each time. A browser whose page is
    // not at a loopback name (on another device, or at this computer's own `.local` name) keeps none whatever the lock: over
    // plain http it ignores the Clear-Site-Data that makes a browser forget its copies when the lock goes on (A12d), so
    // nothing could ever take one off it.
    reply.header('cache-control', auth.isEnabled() || !mayStore(req) ? 'no-store' : THUMB_CACHE);
    reply.header('content-type', 'image/jpeg');
    reply.header('content-length', file.size);
    return reply.send(createReadStream(path));
  });
}
