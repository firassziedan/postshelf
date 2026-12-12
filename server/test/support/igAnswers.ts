import type { BridgeResponse } from '../../../shared/instagram.ts';
import { shortcodeToPk } from '../../src/instagram/shortcode.ts';

// Made-up answers of Instagram's private API for tests: media objects whose links point at a local fake CDN, and the
// bridge responses that carry them. Nothing here ever goes to Instagram.

export type MediaOptions = { isPrivate?: boolean | null; username?: string; fullName?: string; caption?: string | null };

/** The `oe` of a link that expires `hours` from `nowMs`, as hex unix seconds. */
export const oeIn = (hours: number, nowMs: number) => Math.floor(nowMs / 1000 + hours * 3600).toString(16);

/**
 * A reel as Instagram describes it: two poster sizes (the 480 one is the thumbnail) and one video, all at `cdn`. The
 * image links expire in 100 h and the video in 30 h, counted from `nowMs`.
 */
export function igReel(code: string, cdn: string, nowMs: number, opts: MediaOptions = {}): Record<string, unknown> {
  const user: Record<string, unknown> = { username: opts.username ?? 'ig_owner', full_name: opts.fullName ?? 'IG Owner' };
  if (opts.isPrivate !== null) user.is_private = opts.isPrivate ?? true;
  return {
    code,
    media_type: 2,
    product_type: 'clips',
    taken_at: 1_650_000_000,
    video_duration: 12.5,
    original_width: 1080,
    original_height: 1920,
    image_versions2: {
      candidates: [
        { width: 1080, height: 1920, url: `${cdn}/v/${code}/1080.jpg?oe=${oeIn(100, nowMs)}` },
        { width: 480, height: 853, url: `${cdn}/v/${code}/480.jpg?oe=${oeIn(100, nowMs)}` },
      ],
    },
    video_versions: [{ width: 720, height: 1280, url: `${cdn}/v/${code}.mp4?oe=${oeIn(30, nowMs)}` }],
    user,
    caption: opts.caption === null ? null : { text: opts.caption ?? 'A caption from Instagram #fromig' },
  };
}

/**
 * A carousel of `slides` (`'image'` or `'video'`, in order) at `cdn`: slide n's picture is `/c/<code>/<n>.jpg` and its
 * video `/c/<code>/<n>.mp4`, all expiring 30 h from `nowMs`.
 */
export function igCarousel(code: string, cdn: string, nowMs: number, slides: ('image' | 'video')[]): Record<string, unknown> {
  const oe = oeIn(30, nowMs);
  return {
    code,
    media_type: 8,
    product_type: 'carousel_container',
    carousel_media_count: slides.length,
    carousel_media: slides.map((kind, i) => ({
      media_type: kind === 'video' ? 2 : 1,
      image_versions2: { candidates: [{ width: 1080, height: 1350, url: `${cdn}/c/${code}/${i + 1}.jpg?oe=${oe}` }] },
      ...(kind === 'video' && { video_versions: [{ width: 720, height: 900, url: `${cdn}/c/${code}/${i + 1}.mp4?oe=${oe}` }] }),
    })),
    user: { username: 'ig_owner', full_name: 'IG Owner', is_private: true },
    caption: { text: 'A carousel' },
  };
}

/** A bridge response carrying `body` as Instagram's JSON for `path`. */
export const igAnswer = (path: string, status: number, body: unknown): BridgeResponse => ({
  status,
  finalUrl: `https://www.instagram.com${path}`,
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(body),
});

/** Instagram's answer for a post it no longer shows. */
export const NOT_FOUND_BODY = { message: 'Media not found or unavailable', status: 'fail' };

/**
 * A `respond` for the fake extension: media info for the posts in `medias` (by their pk), 404 for any other, and the
 * saved-feed page `pages[cursor]` (the first page is `pages['']`) when there is one.
 */
export function igResponder(medias: Record<string, unknown>[], pages: Record<string, Record<string, unknown>[]> = {}) {
  const byPk = new Map(medias.map((media) => [shortcodeToPk(String(media.code)), media]));
  return (path: string): BridgeResponse => {
    const url = new URL(path, 'https://www.instagram.com');
    if (url.pathname === '/api/v1/feed/saved/posts/') {
      const items = pages[url.searchParams.get('max_id') ?? ''];
      if (items === undefined) return igAnswer(path, 404, NOT_FOUND_BODY);
      return igAnswer(path, 200, { items: items.map((media) => ({ media })), more_available: true, next_max_id: 'next', status: 'ok' });
    }
    const info = /^\/api\/v1\/media\/(\d+)\/info\/$/.exec(url.pathname);
    const media = info === null ? undefined : byPk.get(info[1]);
    if (media === undefined) return igAnswer(path, 404, NOT_FOUND_BODY);
    return igAnswer(path, 200, { items: [media], num_results: 1, status: 'ok' });
  };
}
