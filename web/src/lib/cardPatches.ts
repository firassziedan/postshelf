import type { QueryClient } from '@tanstack/react-query';
import type { CardPatch } from '../../../shared/instagram.ts';
import type { PostDetail } from '../../../shared/types.ts';
import { queryKeys } from '../api/keys.ts';
import { patchCachedMany } from '../api/optimistic.ts';
import type { Edit } from '../api/optimistic.ts';

/** Download states that change what a patch cannot carry: the size, error and time of the download, and the counts. */
const SETTLED: ReadonlySet<string> = new Set(['done', 'failed', 'none']);

/**
 * The patches of one event as one edit per post: two patches of the same post are merged, the later one winning, which
 * is what applying them one after the other would leave.
 */
export function editsOf(patches: CardPatch[]): Map<number, Edit> {
  const merged = new Map<number, Omit<CardPatch, 'id'>>();
  for (const { id, ...fields } of patches) merged.set(id, { ...merged.get(id), ...fields });
  return new Map([...merged].map(([id, fields]) => [id, { change: () => fields }]));
}

/**
 * Applies a `cards` event: each patch changes the cached card of its post in every loaded list window, and its cached
 * detail, in place. No list is refetched, so the list on screen keeps its posts and order (a thumbnail or a badge just
 * appears). Posts that are not cached are left alone: they arrive with the new fields when they are fetched. The whole
 * event is written in one pass, so the grid re-renders once for it, however many posts it carries (a feed page is 50).
 *
 * A download that ended, failed or was deleted also changes fields only the detail has (its size, error and time) and
 * the sidebar's counts: the post's cached detail and the counts are marked out of date (read again only where shown),
 * and so is its playback when its files are gone.
 */
export function applyCardPatches(qc: QueryClient, patches: CardPatch[]): void {
  patchCachedMany(qc, editsOf(patches));
  let counts = false;
  for (const { id, downloadState } of patches) {
    if (downloadState === undefined || !SETTLED.has(downloadState)) continue;
    counts = true;
    const isThisPost = (data: unknown) => (data as PostDetail | undefined)?.id === id;
    void qc.invalidateQueries({ queryKey: queryKeys.post, predicate: (query) => isThisPost(query.state.data) });
    if (downloadState !== 'done') void qc.invalidateQueries({ queryKey: ['playback', id] });
  }
  if (counts) void qc.invalidateQueries({ queryKey: queryKeys.counts });
}
