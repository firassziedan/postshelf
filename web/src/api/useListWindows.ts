import { useQueries, useQueryClient } from '@tanstack/react-query';
import type { LibraryQuery, PostCard } from '../../../shared/types.ts';
import { pagesForRange } from '../lib/gridLayout.ts';
import type { Span } from '../lib/groupRows.ts';
import { PAGE_SIZE, postsWindowOptions } from './hooks.ts';
import type { PostsPage } from './hooks.ts';

type ListWindowsInput = {
  query: LibraryQuery;
  /** The first window, owned by the component that calls `usePostsWindow`; undefined until it has loaded. */
  first: PostsPage | undefined;
  /** `first` is the previous query's, kept until this query's arrives: no other window is wanted yet. */
  stale: boolean;
  /**
   * The posts in view, as the first and last item index (inclusive), however the caller lays them out (the
   * grid has several to a row, the list one); null while nothing is laid out. Windows are fetched for this range.
   * Several spans when a grouped list has collapsed groups in view: the posts of those are not fetched.
   */
  range: Span | readonly Span[] | null;
  /** Whether the position is changing right now (the virtualizer's `isScrolling`). */
  scrolling: boolean;
};

/**
 * The rest of a list's windows (see PAGE_SIZE), for the posts in view. Windows already loaded are reused. While
 * the position is changing, only a window next to one already loaded is fetched at once (scrolling on); a jump
 * (dragging the scrollbar) would pass over many windows nobody looks at, so what it lands on waits until the
 * scrolling stops. Window 0 is `first`, not fetched here.
 *
 * Returns `postAt(index)` (the post at an item index, or undefined while its window has not arrived) and the
 * windows whose request failed, for a retry banner. Shared by the grid and the list so the fetch rule lives once.
 */
export function useListWindows({ query, first, stale, range, scrolling }: ListWindowsInput) {
  const total = first?.total;
  const qc = useQueryClient();
  const hasWindow = (page: number) =>
    page === 0 ? first !== undefined : qc.getQueryData(postsWindowOptions(query, page).queryKey) !== undefined;
  const spans: readonly Span[] = range === null ? [] : 'first' in range ? [range] : range;
  const wanted =
    total !== undefined && !stale
      ? [...new Set(spans.flatMap((span) => pagesForRange(span.first, span.last, total)))].filter((p) => p > 0).sort((a, b) => a - b)
      : [];
  const windows = useQueries({
    queries: wanted.map((page) => ({
      ...postsWindowOptions(query, page),
      enabled: !scrolling || hasWindow(page - 1) || hasWindow(page + 1),
    })),
  });
  const loaded = new Map(wanted.map((page, i) => [page, windows[i].data]));
  const failedWindows = windows.filter((w) => w.isError);

  const postAt = (index: number): PostCard | undefined => {
    const page = Math.floor(index / PAGE_SIZE);
    return (page === 0 ? first : loaded.get(page))?.items[index - page * PAGE_SIZE];
  };
  return { postAt, failedWindows };
}
