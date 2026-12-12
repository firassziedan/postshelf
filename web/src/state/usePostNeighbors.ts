import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { LibraryQuery } from '../../../shared/types.ts';
import { neighborIdOptions, postIdsOptions, postOptions } from '../api/hooks.ts';
import { neighborIds } from '../lib/postNavigation.ts';

/**
 * How long the details of a neighbouring post, fetched while this one is shown, count as fresh to a further
 * prefetch of it (this effect running again for the same post). Opening that post does fetch it once more:
 * the popup's own `usePost` observer has no staleTime, so it refetches on mount. That is harmless, the
 * prefetched details are on screen at once and the refetch only updates them.
 */
const AHEAD_FRESH_MS = 30_000;

export type Step = 'prev' | 'next';

export type PostNeighbors = {
  /**
   * There is nothing to show yet: the list's snapshot has not arrived, or no post has been shown to take the
   * neighbours of. After that it stays false, also while the next post loads.
   */
  loading: boolean;
  /** Where the post is in the list (1-based, and the list's length); null when the list does not hold it. */
  position: { number: number; total: number } | null;
  hasPrev: boolean;
  hasNext: boolean;
  /**
   * The id of the post before or after, to open it (A19), once it is known to be in the library. Rejects (a failed
   * request, a post that is gone) with the reason to show.
   */
  idOf: (step: Step) => Promise<number>;
};

/** Makes sure of the neighbour `id` at `index` as soon as there is one, so that stepping to it is immediate. */
function useNeighborId(query: LibraryQuery, index: number, id: number | null) {
  return useQuery({ ...neighborIdOptions(query, index, id ?? 0), enabled: id !== null });
}

/**
 * The posts before and after post `postId` in the list `query` describes: the same snapshot the grid and the
 * list are built from (see postIdsOptions), so stepping goes in the order they show, and keeps that order
 * while posts are marked watched. As soon as the post is shown, both neighbours are made sure of and their
 * details are fetched, so that Prev and Next both open at once.
 *
 * `postId` is undefined while a post is loading; the neighbours of the last post shown then stay, so the
 * buttons and the count do not vanish and come back.
 */
export function usePostNeighbors(query: LibraryQuery, postId: number | undefined): PostNeighbors {
  const qc = useQueryClient();
  const snapshot = useQuery(postIdsOptions(query));
  const ids = snapshot.data?.ids;

  const [lastShown, setLastShown] = useState(postId);
  if (postId !== undefined && postId !== lastShown) setLastShown(postId);
  const current = postId ?? lastShown;

  const near = useMemo(() => (ids && current !== undefined ? neighborIds(ids, current) : null), [ids, current]);
  const index = near?.index ?? null;

  const prevId = useNeighborId(query, (index ?? 0) - 1, near?.prev ?? null).data;
  const nextId = useNeighborId(query, (index ?? 0) + 1, near?.next ?? null).data;
  useEffect(() => {
    for (const id of [prevId, nextId])
      if (id !== undefined) void qc.prefetchQuery({ ...postOptions(id), staleTime: AHEAD_FRESH_MS });
  }, [qc, prevId, nextId]);

  const idOf = (step: Step): Promise<number> => {
    const id = step === 'prev' ? near?.prev : near?.next;
    if (index === null || id === null || id === undefined)
      return Promise.reject(new Error('There is no post in that direction.'));
    return qc.fetchQuery(neighborIdOptions(query, step === 'prev' ? index - 1 : index + 1, id));
  };

  return {
    loading: snapshot.isPending || current === undefined,
    position: near && index !== null && ids ? { number: index + 1, total: ids.length } : null,
    hasPrev: near?.prev != null,
    hasNext: near?.next != null,
    idOf,
  };
}
