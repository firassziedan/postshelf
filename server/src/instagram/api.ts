import type { Lane } from '../../../shared/instagram.ts';
import { IgRequestError } from './errors.ts';
import { mediaInfoPath, parseMediaInfo, parseSavedFeedPage, savedFeedPath } from './feed.ts';
import type { SavedFeedPage } from './feed.ts';
import { isRecord } from './media.ts';
import type { ParsedMedia } from './media.ts';
import type { Pacer } from './pacer.ts';
import { shortcodeToPk } from './shortcode.ts';

/**
 * Instagram's API as the app uses it (spec §8.3): a page of the saved feed, and one post's media info. This is the
 * only code that knows Instagram's endpoints, so they can be swapped (for GraphQL, say) without touching the refresh
 * or the sync. Every request goes through the pacer, so its rejections (`IgUnavailableError`, `IgHardStopError`,
 * `IgRequestError`) come through unchanged. `signal` gives up a request that has not been answered yet.
 */
export type InstagramApi = {
  /** The page of saved posts after `cursor` (the previous page's `nextMaxId`; null for the first page). */
  savedFeedPage(cursor: string | null, lane: Lane, signal?: AbortSignal): Promise<SavedFeedPage>;
  /** One post by its shortcode, or `'unavailable'` when Instagram says it is gone or hidden from this account. */
  mediaInfo(shortcode: string, lane: Lane, signal?: AbortSignal): Promise<ParsedMedia | 'unavailable'>;
};

/**
 * The API over the pacer. A saved-feed page Instagram calls unavailable is no verdict on any post, so it is an
 * `IgRequestError` (worth asking again later). So is a saved-feed answer without an `items` list or a boolean
 * `more_available` (P47), which would otherwise read as a last page and end a sync pass early, and a media-info
 * answer whose post cannot be read:
 * only Instagram saying the post is gone marks it unavailable, never an answer the app failed to understand.
 */
export function createInstagramApi(pacer: Pick<Pacer, 'request'>): InstagramApi {
  return {
    async savedFeedPage(cursor, lane, signal) {
      const result = await pacer.request({ lane, kind: 'saved_feed', path: savedFeedPath(cursor) }, signal);
      if (result.type === 'unavailable') throw new IgRequestError(result.reason);
      const { data } = result;
      if (!isRecord(data) || !Array.isArray(data.items) || typeof data.more_available !== 'boolean')
        throw new IgRequestError('unreadable_page');
      return parseSavedFeedPage(data);
    },
    async mediaInfo(shortcode, lane, signal) {
      const path = mediaInfoPath(shortcodeToPk(shortcode));
      const result = await pacer.request({ lane, kind: 'media_info', path }, signal);
      if (result.type === 'unavailable') return 'unavailable';
      const media = parseMediaInfo(result.data);
      if (media === null) throw new IgRequestError('unreadable_media');
      return media;
    },
  };
}
