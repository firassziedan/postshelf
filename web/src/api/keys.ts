// Cache keys and list paging, apart from the hooks so that layout code can use them without React Query.

/** The first element of every cache key, so a whole family can be found, patched or invalidated at once. */
export const queryKeys = {
  /** A list's snapshot: every id its query matches, in order (see postsQueries.ts). */
  postIds: ['postIds'],
  /** The cards of one window of a list's snapshot. */
  postCards: ['postCards'],
  post: ['post'],
  /** A post the popup steps to, once it is known to be in the library (see neighbors.ts). */
  neighbor: ['neighbor'],
  counts: ['counts'],
  /**
   * One account's numbers. Under `counts`, so that whatever refreshes the sidebar's numbers (a watched toggle, a bulk
   * action) refreshes the profile's too.
   */
  profile: ['counts', 'profile'],
  /**
   * The accounts that have a profile. New posts change them: an import commit refetches everything, and a sync that
   * adds posts refetches these (see useServerEvents).
   */
  profiles: ['profiles'],
  labels: ['labels'],
  folders: ['folders'],
  imports: ['imports'],
} as const;

/**
 * Both families that make up a list, in the order they are invalidated: the snapshot first, so that a window
 * refetched right after it waits for the new snapshot instead of slicing the old one.
 */
export const LIST_KEYS = [queryKeys.postIds, queryKeys.postCards] as const;

/** Posts per list window; window `n` holds the posts at `n * PAGE_SIZE` and after in the list's snapshot. */
export const PAGE_SIZE = 200;
