import { keepPreviousData, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import type {
  Folder,
  ImportSummary,
  Label,
  LibraryQuery,
  PostCard,
  PostDetail,
  PostGroup,
  PostIds,
  ProfileDetail,
  ProfileList,
  SidebarCounts,
} from '../../../shared/types.ts';
import { listSearch } from '../lib/listSearch.ts';
import { api } from './client.ts';
import { LIST_KEYS, PAGE_SIZE, queryKeys } from './keys.ts';

// Reading: the library's lists, one post, the sidebar counts, labels, folders and the import history.

/**
 * One window of a list: `total` is the length of the whole list (its snapshot), `offset` where the window starts, and
 * `groups` the list's groups when it is grouped (the snapshot's, the same in every window).
 */
export type PostsPage = { total: number; offset: number; items: PostCard[]; groups?: PostGroup[] };

/** A list's snapshot. */
export type { PostIds };

/** The serialized query whose list is on screen; see {@link useRefetchOnQueryChange}. */
let shownList: string | undefined;

/**
 * When the query on screen changes, every cached list that has data is refetched (the ones on screen now
 * at once, the others the next time they are shown), so a list never comes back from the cache out of date.
 * Between query changes nothing refetches a list, which is what keeps edits from making the grid jump.
 */
function useRefetchOnQueryChange(serialized: string): void {
  const qc = useQueryClient();
  useEffect(() => refetchListsOnQueryChange(qc, serialized), [qc, serialized]);
}

/** The effect of {@link useRefetchOnQueryChange}, on its own so that it can be tested without rendering. */
export function refetchListsOnQueryChange(qc: QueryClient, serialized: string): void {
  if (shownList !== undefined && shownList !== serialized)
    // Lists without data are being fetched for the first time right now: leave those alone, and do not
    // restart a fetch of the new list that its own mount has just begun.
    for (const queryKey of LIST_KEYS)
      void qc.invalidateQueries({ queryKey, predicate: (q) => q.state.data !== undefined }, { cancelRefetch: false });
  shownList = serialized;
}

/**
 * A list's snapshot: the id of every post its query matches, in order, taken once. The key is
 * `['postIds', serializedQuery]`. The list's windows are slices of it (below), so they always line up,
 * whatever edits happen in between: an edit that takes a post out of the view (marked watched in the
 * unwatched view, say) leaves its card in place instead of shifting every window fetched after it.
 * A snapshot is never refetched on its own; it is taken afresh when the query changes and after bulk
 * actions, imports and label/folder deletion, which invalidate every list.
 *
 * The request is not tied to an abort signal: a window waits on this fetch (see below), and when the
 * snapshot's only observer goes away while it is under way (the grid giving way to the list, say) a signal
 * would cancel the request under that window, which would then fail and retry after a second. Left to finish,
 * the snapshot lands in the cache for whoever needs it.
 */
export const postIdsOptions = (query: LibraryQuery) => {
  const serialized = serializeLibraryQuery(query).toString();
  return queryOptions({
    queryKey: [...queryKeys.postIds, serialized],
    // A grouped list's groups are read in the browser's time zone, sent as `tz`; the key is the query alone.
    queryFn: () => api.get<PostIds>(`/api/posts/ids?${listSearch(query)}`),
    staleTime: Infinity,
    // Fetched by the window that needs it, which retries a failure itself: retrying here too would multiply
    // the tries, and keep the page waiting several times longer before it can say the server is unreachable.
    retry: false,
  });
};

/**
 * One window of the library for a query: the cards of its slice of the list's snapshot. The key is
 * `['postCards', serializedQuery, pageIndex]`.
 *
 * A window is never refetched on its own (`staleTime: Infinity`), and edits patch the cached cards (see
 * optimistic.ts), so the list on screen stays as it is. When a list is invalidated its snapshot is too (and
 * first, see LIST_KEYS): the window's fetch then waits for the snapshot being taken, and slices that.
 */
export const postsWindowOptions = (query: LibraryQuery, pageIndex: number) => {
  const serialized = serializeLibraryQuery(query).toString();
  return queryOptions({
    queryKey: [...queryKeys.postCards, serialized, pageIndex],
    queryFn: async ({ client, signal }): Promise<PostsPage> => {
      const { ids, groups } = await client.fetchQuery(postIdsOptions(query));
      const offset = pageIndex * PAGE_SIZE;
      const slice = ids.slice(offset, offset + PAGE_SIZE);
      const items =
        slice.length === 0 ? [] : (await api.get<{ items: PostCard[] }>(`/api/posts/cards?ids=${slice.join(',')}`, signal)).items;
      return { total: ids.length, offset, items, ...(groups && { groups }) };
    },
    staleTime: Infinity,
  });
};

/**
 * `keepPrevious`: while a window that is not cached yet loads, hand back the one the hook returned before
 * (of the previous query), flagged `isPlaceholderData`, so a list can stay on screen until its replacement
 * arrives. Use it only for the window that stands for the whole list (the first one).
 *
 * Call this in one component per list. Its refetch of the lists on screen (see above) runs in that
 * component's effects, after those of its children and of components rendered before it have moved their
 * observers to the new query, which is what keeps it to one request per window. So observers of other
 * windows of the same list belong in child components (as in LibraryGrid), and anything else that only
 * reads a window uses `useQuery(postsWindowOptions(...))`, not this hook.
 */
export function usePostsWindow(query: LibraryQuery, pageIndex: number, options: { keepPrevious?: boolean } = {}) {
  const result = useQuery({
    ...postsWindowOptions(query, pageIndex),
    ...(options.keepPrevious && { placeholderData: keepPreviousData }),
  });
  // Holds on to the list's snapshot while the list is shown: one nobody watches is dropped from the cache
  // after a few minutes, and the windows fetched after that would slice a new one.
  useQuery(postIdsOptions(query));
  // After useQuery: its effect moves the observer to the new query first, so only the new list is refetched.
  useRefetchOnQueryChange(serializeLibraryQuery(query).toString());
  return result;
}

/**
 * The details of one post, by id or shortcode. The key holds the string form, so an id given as a number (a prefetch,
 * the move to the id address) and the same id read from the popup's address (`/p/42`) share one entry (A19).
 */
export const postOptions = (idOrShortcode: string | number | undefined) =>
  queryOptions({
    queryKey: [...queryKeys.post, String(idOrShortcode)],
    queryFn: ({ signal }) => api.get<PostDetail>(`/api/posts/${encodeURIComponent(String(idOrShortcode))}`, signal),
    enabled: idOrShortcode !== undefined,
  });

/** One post with everything the panel shows, by numeric id or shortcode. Waits for a key. */
export const usePost = (idOrShortcode: string | number | undefined) => useQuery(postOptions(idOrShortcode));

export const countsOptions = () =>
  queryOptions({ queryKey: queryKeys.counts, queryFn: ({ signal }) => api.get<SidebarCounts>('/api/counts', signal) });

export const useCounts = () => useQuery(countsOptions());

/** The accounts with a profile, most saved first: the first `limit` of them, or all without one. */
export const useProfiles = (limit?: number) =>
  useQuery({
    queryKey: [...queryKeys.profiles, limit ?? 'all'],
    queryFn: ({ signal }) => api.get<ProfileList>(limit === undefined ? '/api/profiles' : `/api/profiles?limit=${limit}`, signal),
  });

/** One account's numbers; waits for an account. */
export const useProfile = (username: string | null) =>
  useQuery({
    queryKey: [...queryKeys.profile, username],
    queryFn: ({ signal }) => api.get<ProfileDetail>(`/api/profiles/${encodeURIComponent(username ?? '')}`, signal),
    enabled: username !== null,
  });

export const useLabels = () =>
  useQuery({ queryKey: queryKeys.labels, queryFn: ({ signal }) => api.get<Label[]>('/api/labels', signal) });

export const useFolders = () =>
  useQuery({ queryKey: queryKeys.folders, queryFn: ({ signal }) => api.get<Folder[]>('/api/folders', signal) });

export const useImports = () =>
  useQuery({ queryKey: queryKeys.imports, queryFn: ({ signal }) => api.get<ImportSummary[]>('/api/imports', signal) });
