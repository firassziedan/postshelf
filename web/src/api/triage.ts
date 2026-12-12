import { queryOptions } from '@tanstack/react-query';
import { normalizedQueryKey } from '../../../shared/query.ts';
import type { LibraryQuery, TriageResume } from '../../../shared/types.ts';
import { listSearch } from '../lib/listSearch.ts';
import { api } from './client.ts';

// Triage's resume position, one per filter: where triage of a list goes on from, and the post it shows now.

/**
 * Where triage of the list `query` describes goes on from, or null (nothing saved, or the list's first post). Read
 * afresh each time triage opens, and never kept (the position moves with every post shown). Never retried: a failure
 * already has words (triage starts from the top and says so, keeping the saved place), and retrying would only hold the
 * first post back for seconds. The key is `['triagePosition', normalizedQueryKey(query)]`.
 */
export const triageResumeOptions = (query: LibraryQuery) => {
  // A grouped list's order follows its groups, read in the browser's time zone (`tz`), as its ids are.
  const search = listSearch(query);
  return queryOptions({
    queryKey: ['triagePosition', normalizedQueryKey(query)],
    queryFn: ({ signal }) => api.get<TriageResume | null>(`/api/triage/position${search === '' ? '' : `?${search}`}`, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
};

/** Saves `postId` as the post triage shows for the filter `query`, the library query as the URL's search string holds it. */
export const saveTriagePosition = (query: string, postId: number): Promise<void> =>
  api.put<void>('/api/triage/position', { query, postId });

/** How long a post must stay shown before it is saved as the place to go on from: quick steps save only the last. */
export const POSITION_SAVE_DELAY_MS = 500;

export type PositionSaver = {
  /** Post `postId` is shown now: it is saved once it has stayed so for the delay. */
  save(postId: number): void;
  /** Saves the post waiting to be saved now (triage is being left). */
  flush(): void;
  /** Forgets the post waiting to be saved. */
  cancel(): void;
};

/**
 * Saves the post triage shows with `send`, `delayMs` after it shows, so that stepping quickly through posts costs one
 * request, for the post it ended on. A save that fails is not reported: it only means the next visit starts from an
 * earlier post.
 */
export function createPositionSaver(send: (postId: number) => Promise<unknown>, delayMs = POSITION_SAVE_DELAY_MS): PositionSaver {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: number | null = null;
  const flush = () => {
    clearTimeout(timer);
    if (waiting === null) return;
    const postId = waiting;
    waiting = null;
    send(postId).catch(() => {});
  };
  return {
    save(postId) {
      waiting = postId;
      clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel() {
      clearTimeout(timer);
      waiting = null;
    },
  };
}
