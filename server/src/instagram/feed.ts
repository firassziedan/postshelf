import { ValidationError } from '../library/errors.ts';
import { isRecord, parseMedia } from './media.ts';
import type { ParsedMedia } from './media.ts';

/** How many saved posts one feed page asks for. */
export const SAVED_FEED_COUNT = 50;

/**
 * Keys of a saved-feed item that may hold when the post was saved (unix seconds). Instagram's response has not been
 * checked for such a field yet, so it is empty and every `savedAt` is null; the live spike (Task 23) fills it in.
 */
export const SAVED_AT_KEYS: readonly string[] = [];

/** The path (and query) of one saved-feed page; `cursor` is the previous page's `next_max_id`. */
export function savedFeedPath(cursor: string | null): string {
  const path = `/api/v1/feed/saved/posts/?count=${SAVED_FEED_COUNT}`;
  return cursor ? `${path}&max_id=${encodeURIComponent(cursor)}` : path;
}

/** The path of one post's media info; `pk` is the decimal id from `shortcodeToPk`. */
export function mediaInfoPath(pk: string): string {
  if (!/^[0-9]+$/.test(pk)) throw new ValidationError('A post id is made of digits only');
  return `/api/v1/media/${pk}/info/`;
}

export type SavedFeedPage = {
  items: { media: ParsedMedia; savedAt: number | null }[];
  moreAvailable: boolean;
  nextMaxId: string | null;
  /** Entries that could not be read as a post. */
  skipped: number;
};

/** The first of `keys` that holds a number on the feed item. */
function savedAtOf(entry: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = entry[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

/** The next page's cursor: a non-empty string, or a number written as text (P57); null for anything else. */
function cursorOf(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

/**
 * Reads one page of the saved feed. A page that is not an object with `items` reads as empty. `nextMaxId` is null when
 * the page names no usable cursor, which ends the feed only together with `moreAvailable` false (see sync.ts).
 */
export function parseSavedFeedPage(data: unknown, savedAtKeys: readonly string[] = SAVED_AT_KEYS): SavedFeedPage {
  const page: SavedFeedPage = { items: [], moreAvailable: false, nextMaxId: null, skipped: 0 };
  if (!isRecord(data) || !Array.isArray(data.items)) return page;
  for (const entry of data.items) {
    if (!isRecord(entry)) {
      page.skipped += 1;
      continue;
    }
    const media = parseMedia(entry.media);
    if (media === null) page.skipped += 1;
    else page.items.push({ media, savedAt: savedAtOf(entry, savedAtKeys) });
  }
  page.moreAvailable = data.more_available === true;
  page.nextMaxId = cursorOf(data.next_max_id);
  return page;
}

/** Reads the answer of a media-info request: the post at `items[0]`, or null when there is none. */
export function parseMediaInfo(data: unknown): ParsedMedia | null {
  return isRecord(data) && Array.isArray(data.items) ? parseMedia(data.items[0]) : null;
}
