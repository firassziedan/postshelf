import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { BridgeResponse } from '../../shared/instagram.ts';
import type { PostCard } from '../../shared/types.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { encodeBlockJpeg, hash, hslToRgb } from './lib/blockJpeg.ts';
import type { Rgb } from './lib/blockJpeg.ts';
import { connectFakeExtension } from '../test/support/fakeExtension.ts';
import type { FakeExtension, RefusedError } from '../test/support/fakeExtension.ts';

// Mock Instagram, for browser checks of the dashboard with no traffic to Instagram at all (dev only; tests never start
// it). It pairs with a dashboard on 127.0.0.1 as a fake PostShelf Bridge extension and answers its saved-feed and post-info
// jobs with made-up posts for the shortcodes that library really has. Their media links point to a fake CDN it serves
// on the next port, so start the dashboard with IGD_TEST_CDN_ORIGIN=http://127.0.0.1:<port + 1>.
//
//   node server/scripts/mock-instagram.ts --port 4417 [--checkpoint] [--429] [--expire-now]
//
// --checkpoint: the next answer is checkpoint_required. --429: the next answer is a 429. --expire-now: every media
// link has already expired (the fake CDN answers 403, as the real one does). Videos are the file at IGD_MOCK_VIDEO
// (none by default: then the fake CDN answers 404 for videos).

const MOCK_ACCOUNT = 'mock-user';
const REAL_APP_PORTS = new Set([4317, 5173]); // the user's own dashboard, and the dev server that proxies to it
const ANSWER_DELAY_MS = 400;
const LINK_LIFETIME_S = 6 * 3600;
const PAGE_MAX = 50;
const CARDS_PER_REQUEST = 500;
const IMAGE_SIZE = { width: 72, height: 128 }; // 9 × 16 blocks of 8 px

type LibraryPost = Pick<PostCard, 'shortcode' | 'kind' | 'ownerUsername' | 'savedAt'>;

function fail(message: string): never {
  console.error(`mock-instagram: ${message}`);
  process.exit(1);
}

// ------------------------------------------------------------------------------------------------------------------
// A small baseline JPEG per post: a vertical gradient between two colours drawn from its shortcode, so tiles differ.
// ------------------------------------------------------------------------------------------------------------------

function makeJpeg(seed: string): Buffer {
  const { width, height } = IMAGE_SIZE;
  const h = hash(seed);
  const top = hslToRgb(h % 360, 0.65, 0.55);
  const bottom = hslToRgb((h % 360) + 40 + ((h >>> 9) % 100), 0.6, 0.3);
  const rows = height / 8;
  return encodeBlockJpeg(width / 8, rows, (_col, row): Rgb => {
    const t = row / (rows - 1);
    const at = (c: number) => top[c] + (bottom[c] - top[c]) * t;
    return [at(0), at(1), at(2)];
  });
}

// ------------------------------------------------------------------------------------------------------------------
// The fake CDN: generated images, the IGD_MOCK_VIDEO file for videos, with Range support, and 403 once `oe=` is past.
// ------------------------------------------------------------------------------------------------------------------

type Body = { size: number; type: string; read(start: number, end: number): Buffer | NodeJS.ReadableStream };

/** Answers `body` whole or the one byte range asked for (a 416 for a range outside it). */
function sendBody(req: IncomingMessage, res: ServerResponse, body: Body): void {
  const headers = { 'content-type': body.type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' };
  const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let [start, end, status] = [0, body.size - 1, 200];
  if (match !== null && (match[1] !== '' || match[2] !== '')) {
    status = 206;
    if (match[1] === '') start = Math.max(0, body.size - Number(match[2]));
    else [start, end] = [Number(match[1]), match[2] === '' ? end : Math.min(Number(match[2]), end)];
    if (start > end || start >= body.size) {
      res.writeHead(416, { 'content-range': `bytes */${body.size}` });
      return void res.end();
    }
  }
  const range = status === 206 ? { 'content-range': `bytes ${start}-${end}/${body.size}` } : {};
  res.writeHead(status, { ...headers, ...range, 'content-length': end - start + 1 });
  if (req.method === 'HEAD') return void res.end();
  const data = body.read(start, end);
  if (Buffer.isBuffer(data)) res.end(data);
  else data.pipe(res);
}

function startCdn(port: number, videoPath: string | null): Promise<() => Promise<void>> {
  const images = new Map<string, Buffer>();
  const videoSize = videoPath === null ? 0 : statSync(videoPath).size;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const oe = Number.parseInt(url.searchParams.get('oe') ?? '', 16);
    const image = /^\/v\/t51\/([A-Za-z0-9_-]{1,64})\/(\d{1,2})\/\d{1,4}\.jpg$/.exec(url.pathname);
    const video = /^\/v\/t16\/[A-Za-z0-9_-]{1,64}\/\d{1,2}\.mp4$/.test(url.pathname);
    const plain = (status: number, text: string) => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(text);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, 'Method not allowed');
    if (image === null && !video) return plain(404, 'Not found');
    if (!(oe * 1000 > Date.now())) return plain(403, 'URL signature expired');
    if (image !== null) {
      const key = `${image[1]}/${image[2]}`;
      if (!images.has(key)) images.set(key, makeJpeg(key));
      const jpeg = images.get(key)!;
      return sendBody(req, res, { size: jpeg.length, type: 'image/jpeg', read: (start, end) => jpeg.subarray(start, end + 1) });
    }
    if (videoPath === null) return plain(404, 'No video: set IGD_MOCK_VIDEO to a local MP4 file');
    sendBody(req, res, { size: videoSize, type: 'video/mp4', read: (start, end) => createReadStream(videoPath, { start, end }) });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve(() => new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      })),
    );
  });
}

// ------------------------------------------------------------------------------------------------------------------
// Instagram's answers: a saved feed of the library's own posts in its order (newest saved first), and their media
// info. Every 7th post's owner is private, every 5th post is a carousel of three, reels and TV posts are videos.
// ------------------------------------------------------------------------------------------------------------------

type Media = Record<string, unknown>;

function mockMedia(post: LibraryPost, position: number, cdn: string, expireNow: boolean): Media {
  const nowS = Math.floor(Date.now() / 1000);
  const oe = (expireNow ? nowS - 3600 : nowS + LINK_LIFETIME_S).toString(16);
  const code = post.shortcode;
  const candidates = (n: number) => ({
    candidates: [1080, 480].map((width) => ({
      width,
      height: Math.round((width * 16) / 9),
      url: `${cdn}/v/t51/${code}/${n}/${width}.jpg?oe=${oe}&_nc_mock=1`,
    })),
  });
  const slide = (n: number, isVideo: boolean): Media => ({
    media_type: isVideo ? 2 : 1,
    original_width: 1080,
    original_height: 1920,
    image_versions2: candidates(n),
    ...(isVideo && {
      video_duration: 12.5,
      video_versions: [{ type: 101, width: 720, height: 1280, url: `${cdn}/v/t16/${code}/${n}.mp4?oe=${oe}&_nc_mock=1` }],
    }),
  });
  const carousel = position % 5 === 0;
  const isVideo = post.kind !== 'post';
  const base = carousel
    ? { media_type: 8, carousel_media_count: 3, carousel_media: [slide(1, false), slide(2, true), slide(3, false)] }
    : slide(1, isVideo);
  return {
    ...base,
    code,
    product_type: carousel ? 'carousel_container' : post.kind === 'reel' ? 'clips' : post.kind === 'tv' ? 'igtv' : 'feed',
    taken_at: post.savedAt - 86_400 * (1 + (position % 30)),
    user: {
      username: post.ownerUsername ?? `mock_owner_${position % 50}`,
      full_name: 'Mock Owner',
      is_private: position % 7 === 0,
    },
    caption: { text: `Mock caption for ${code}` },
  };
}

const answer = (path: string, status: number, body: unknown): BridgeResponse => ({
  status,
  finalUrl: `https://www.instagram.com${path}`,
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function createResponder(library: LibraryPost[], cdn: string, flags: { checkpoint: boolean; tooMany: boolean; expireNow: boolean }) {
  // By post id, as the jobs ask: a shortcode's leading "A"s are zeros, so the id does not give the shortcode back.
  const positions = new Map(library.map((post, i) => [shortcodeToPk(post.shortcode), i]));
  const next: ('checkpoint' | '429')[] = [...(flags.checkpoint ? ['checkpoint' as const] : []), ...(flags.tooMany ? ['429' as const] : [])];
  const media = (i: number) => mockMedia(library[i], i + 1, cdn, flags.expireNow);

  return async (path: string): Promise<BridgeResponse> => {
    await sleep(ANSWER_DELAY_MS);
    const forced = next.shift();
    if (forced === 'checkpoint') {
      console.log('[mock] answered checkpoint_required (--checkpoint)');
      return answer(path, 400, { message: 'checkpoint_required', status: 'fail' });
    }
    if (forced === '429') {
      console.log('[mock] answered 429 (--429)');
      return answer(path, 429, '');
    }
    const url = new URL(path, 'https://www.instagram.com');
    if (url.pathname === '/api/v1/feed/saved/posts/') {
      const offset = Number(url.searchParams.get('max_id') ?? 0) || 0;
      const count = Math.min(PAGE_MAX, Number(url.searchParams.get('count') ?? PAGE_MAX) || PAGE_MAX);
      const end = Math.min(library.length, offset + count);
      const items = [];
      for (let i = offset; i < end; i++) items.push({ media: media(i) });
      const more = end < library.length;
      console.log(`[mock] saved posts page from ${offset}: ${items.length} posts${more ? '' : ' (the last page)'}`);
      return answer(path, 200, {
        items,
        num_results: items.length,
        more_available: more,
        ...(more && { next_max_id: String(end) }),
        auto_load_more_enabled: true,
        status: 'ok',
      });
    }
    const info = /^\/api\/v1\/media\/(\d{1,25})\/info\/$/.exec(url.pathname);
    const at = info === null ? undefined : positions.get(info[1].replace(/^0+(?=\d)/, ''));
    if (at === undefined) {
      console.log('[mock] post info: not in the library, answered 404');
      return answer(path, 404, { message: 'Media not found or unavailable', status: 'fail' });
    }
    console.log(`[mock] post info for ${library[at].shortcode}`);
    return answer(path, 200, { items: [media(at)], num_results: 1, more_available: false, status: 'ok' });
  };
}

// ------------------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      checkpoint: { type: 'boolean', default: false },
      '429': { type: 'boolean', default: false },
      'expire-now': { type: 'boolean', default: false },
    },
  });
  const port = /^\d{1,5}$/.test(values.port ?? '') ? Number(values.port) : 0;
  if (port < 1 || port > 65534) fail('give the test dashboard\'s port, e.g. --port 4417');
  if (REAL_APP_PORTS.has(port))
    fail(`refusing to run against port ${port}: that is your real dashboard. The mock would link your library to a fake Instagram account. Start a test dashboard on .dev-data (port 4417) and use --port 4417.`);
  const videoPath = process.env.IGD_MOCK_VIDEO?.trim() || null;
  if (videoPath !== null) {
    try {
      statSync(videoPath);
    } catch {
      fail(`IGD_MOCK_VIDEO is not a file it can read: ${videoPath}`);
    }
  }

  const base = `http://127.0.0.1:${port}`;
  const cdnPort = port + 1;
  const cdn = `http://127.0.0.1:${cdnPort}`;
  console.log(
    [
      'Mock Instagram: for throwaway test libraries only.',
      `It pairs with the dashboard on ${base} as PostShelf Bridge and answers as the Instagram account "${MOCK_ACCOUNT}".`,
      `The first answer links that library to "${MOCK_ACCOUNT}" for good, so use it only with a test library such as .dev-data,`,
      'never with your real one, and never pair the real PostShelf Bridge with a library the mock has used.',
      '',
    ].join('\n'),
  );

  const get = async <T>(path: string): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`);
    } catch {
      return fail(`the dashboard is not running on ${base}. Start it first (see the README).`);
    }
    if (!res.ok) return fail(`the dashboard answered ${res.status} for ${path.split('?')[0]}.`);
    return (await res.json()) as T;
  };
  const { ids } = await get<{ ids: number[] }>('/api/posts/ids?view=all');
  const library: LibraryPost[] = [];
  for (let i = 0; i < ids.length; i += CARDS_PER_REQUEST) {
    const { items } = await get<{ items: PostCard[] }>(`/api/posts/cards?ids=${ids.slice(i, i + CARDS_PER_REQUEST).join(',')}`);
    for (const { shortcode, kind, ownerUsername, savedAt } of items) library.push({ shortcode, kind, ownerUsername, savedAt });
  }
  const { code } = await get<{ code: string }>('/api/instagram/pairing');

  let stopCdn: () => Promise<void>;
  try {
    stopCdn = await startCdn(cdnPort, videoPath);
  } catch (err) {
    return fail(`cannot serve the fake CDN on ${cdn}: ${(err as Error).message}`);
  }
  let fake: FakeExtension;
  try {
    fake = await connectFakeExtension({
      port,
      token: code,
      igUserId: MOCK_ACCOUNT,
      respond: createResponder(library, cdn, { checkpoint: values.checkpoint, tooMany: values['429'], expireNow: values['expire-now'] }),
    });
  } catch (err) {
    await stopCdn();
    const status = (err as RefusedError).status;
    return fail(
      status === 403
        ? 'the dashboard refused the connection (403). Its library may be paired with another extension: press New code in its Settings, then start the mock again.'
        : `could not connect to the dashboard: ${(err as Error).message}`,
    );
  }

  console.log(`Connected with ${library.length} posts from the library. Fake CDN on ${cdn}`);
  console.log(`(the dashboard must run with IGD_TEST_CDN_ORIGIN=${cdn}). Videos: ${videoPath ?? 'none (IGD_MOCK_VIDEO is not set)'}.`);
  console.log('Press Ctrl+C to stop.');

  let stopping = false;
  const stop = async (exitCode: number) => {
    stopping = true;
    await fake.close();
    await stopCdn();
    process.exit(exitCode);
  };
  process.once('SIGINT', () => void stop(0));
  process.once('SIGTERM', () => void stop(0));
  void fake.closed.then(async (closeCode) => {
    if (stopping) return;
    console.error(
      closeCode === 4002
        ? 'mock-instagram: the pairing code changed in Settings. Start the mock again: it reads the new code.'
        : `mock-instagram: the dashboard closed the connection (${closeCode}). Start the mock again once it runs.`,
    );
    await stop(1);
  });
}

await main();
