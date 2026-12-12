import type { PostKind } from '../../../shared/types.ts';

/** One slide of a post: a single image or video, with the largest renditions Instagram offered. */
export type MediaItem = {
  type: 'image' | 'video';
  width: number;
  height: number;
  /** The largest image; for a video, its poster frame. */
  imageUrl: string;
  videoUrl: string | null;
  durationS: number | null;
};

/**
 * A post as the app keeps it. There is no Instagram id here on purpose: ids in the JSON are numbers past 2^53 that
 * `JSON.parse` rounds, so a post's identity is its `code` (and `shortcodeToPk` of it).
 */
export type ParsedMedia = {
  code: string;
  mediaType: 1 | 2 | 8;
  productType: string | null;
  kind: PostKind;
  takenAt: number | null;
  durationS: number | null;
  width: number | null;
  height: number | null;
  carouselCount: number | null;
  owner: { username: string; fullName: string | null; isPrivate: boolean | null } | null;
  caption: string | null;
  thumbUrl: string | null;
  items: MediaItem[];
  /** The earliest `oe` expiry among the thumbnail and every item link, in unix seconds; null when none carries one. */
  expiresAt: number | null;
};

type Sized = { width: number; height: number; url: string };

// A thumbnail is the smallest rendition that is still sharp on a tile.
const THUMB_MIN_WIDTH = 360;
const KINDS: ReadonlyMap<string, PostKind> = new Map([
  ['clips', 'reel'],
  ['igtv', 'tv'],
]);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const asText = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** When a CDN link stops working: its `oe` query parameter is the expiry as hex unix seconds. */
export function urlExpiresAt(url: string): number | null {
  let oe: string | null;
  try {
    oe = new URL(url).searchParams.get('oe');
  } catch {
    return null;
  }
  if (oe === null || !/^[0-9a-f]+$/i.test(oe)) return null;
  const seconds = parseInt(oe, 16);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/** The usable entries (size and link) of an `image_versions2.candidates` or `video_versions` list. */
function renditions(list: unknown): Sized[] {
  const found: Sized[] = [];
  if (!Array.isArray(list)) return found;
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const width = asNumber(entry.width);
    const height = asNumber(entry.height);
    const url = asText(entry.url);
    if (width !== null && height !== null && url !== null) found.push({ width, height, url });
  }
  return found;
}

/** The rendition with the most pixels; the first of equals. */
const largest = (list: Sized[]): Sized | null =>
  list.reduce<Sized | null>((best, r) => (best === null || r.width * r.height > best.width * best.height ? r : best), null);

function pickThumb(candidates: Sized[]): string | null {
  let best: Sized | null = null;
  for (const c of candidates) if (c.width >= THUMB_MIN_WIDTH && (best === null || c.width < best.width)) best = c;
  return (best ?? largest(candidates))?.url ?? null;
}

/** One image or video object (the post itself, or a slide of a carousel); null when it has no image or is another type. */
function parseSlide(source: unknown): { item: MediaItem; candidates: Sized[] } | null {
  if (!isRecord(source) || (source.media_type !== 1 && source.media_type !== 2)) return null;
  const candidates = renditions(isRecord(source.image_versions2) ? source.image_versions2.candidates : undefined);
  const image = largest(candidates);
  if (image === null) return null;
  const isVideo = source.media_type === 2;
  const video = isVideo ? largest(renditions(source.video_versions)) : null;
  const shown = video ?? image;
  const item: MediaItem = {
    type: isVideo ? 'video' : 'image',
    width: shown.width,
    height: shown.height,
    imageUrl: image.url,
    videoUrl: video?.url ?? null,
    durationS: isVideo ? asNumber(source.video_duration) : null,
  };
  return { item, candidates };
}

function parseOwner(user: unknown): ParsedMedia['owner'] {
  if (!isRecord(user)) return null;
  const username = asText(user.username);
  if (username === null) return null;
  return {
    username,
    fullName: asText(user.full_name),
    isPrivate: typeof user.is_private === 'boolean' ? user.is_private : null,
  };
}

/** Reads one media object of Instagram's private API; null when it has no `code` or is not an image, video or carousel. */
export function parseMedia(raw: unknown): ParsedMedia | null {
  if (!isRecord(raw)) return null;
  const code = asText(raw.code);
  const mediaType = raw.media_type;
  if (code === null || (mediaType !== 1 && mediaType !== 2 && mediaType !== 8)) return null;

  const slides = Array.isArray(raw.carousel_media) ? raw.carousel_media : null;
  const carouselLength = slides === null ? null : slides.length;
  const parsed = (mediaType === 8 ? (slides ?? []) : [raw]).flatMap((source) => parseSlide(source) ?? []);
  const items = parsed.map((p) => p.item);
  const thumbUrl = parsed.length > 0 ? pickThumb(parsed[0].candidates) : null;
  const expiries = [thumbUrl, ...items.flatMap((i) => [i.imageUrl, i.videoUrl])]
    .map((url) => (url === null ? null : urlExpiresAt(url)))
    .filter((at) => at !== null);
  const productType = asText(raw.product_type);

  return {
    code,
    mediaType,
    productType,
    kind: (productType !== null && KINDS.get(productType)) || 'post',
    takenAt: asNumber(raw.taken_at),
    durationS: asNumber(raw.video_duration),
    width: asNumber(raw.original_width),
    height: asNumber(raw.original_height),
    carouselCount: mediaType === 8 ? (asNumber(raw.carousel_media_count) ?? carouselLength) : null,
    owner: parseOwner(raw.user),
    caption: isRecord(raw.caption) ? asText(raw.caption.text) : null,
    thumbUrl,
    items,
    expiresAt: expiries.length > 0 ? Math.min(...expiries) : null,
  };
}
