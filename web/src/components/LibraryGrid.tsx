import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import type { Range } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import type { Label, LibraryQuery, PostCard } from '../../../shared/types.ts';
import { useLabels, usePostsWindow, useUpdatePost } from '../api/hooks.ts';
import type { PostsPage } from '../api/hooks.ts';
import { useListWindows } from '../api/useListWindows.ts';
import { GRID_PADDING, gridMetrics } from '../lib/gridLayout.ts';
import { activeHeader, GROUP_HEADER_HEIGHT, headerIndexes, itemSpans, libraryRows, rowOfItem } from '../lib/groupRows.ts';
import { errorMessage } from '../queryClient.ts';
import { useCollapsedGroups } from '../state/collapsedGroups.ts';
import { useListSelection } from '../state/useListSelection.ts';
import { useRegisterReveal } from '../state/useRevealPost.ts';
import { isSelected, selectionSummary } from '../state/selection.ts';
import type { RevealRef } from '../state/useRevealPost.ts';
import { GroupHeader, headerPlacement, useStuckHeaderToggle, withHeader } from './GroupHeader.tsx';
import { GRID_BAR_SPACE, GridSelectionBar } from './GridSelectionBar.tsx';
import { EmptyLibrary, LoadFailed, WindowsFailed } from './LibraryMessage.tsx';
import { PostTile, TileSkeleton } from './PostTile.tsx';

/** Rows of placeholders shown before the first window has arrived. */
const LOADING_ROWS = 4;

/** The width of `el` inside its padding, kept up to date as the window or the sidebar is resized. */
function useContentWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => setWidth(Math.max(0, el.clientWidth - 2 * GRID_PADDING));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return width;
}

type LibraryGridProps = {
  query: LibraryQuery;
  /** Whether anything besides the view and sort is filtering the list; the empty state offers to clear it. */
  filtered: boolean;
  onClearFilters: () => void;
  /** Widens the view to All, keeping the search and filters; the empty state offers it while the view narrows the list. */
  onShowAll?: () => void;
  /** Filled with how to scroll a post into view, for as long as the grid is shown (the post popup asks on closing). */
  revealRef: RevealRef;
};

/**
 * The library as a grid of tiles, as many columns as fit. Only the rows in view exist in the page, and each
 * fetches the 200-post window it falls in (windows already loaded are reused), so a library of tens of
 * thousands scrolls like a short one. Posts whose window has not arrived show as placeholders. A grouped list
 * has a full-width header per group, sticky while its group scrolls, and each group's tiles start on a new row
 * (see groupRows.ts).
 *
 * Posts can be ticked for the bulk bar, as in the list: by each tile's checkbox (on hover; ⋯ → Select on a touch
 * screen), then by a click or tap on any tile, Shift-click for a range. While any is ticked the bar floats at the
 * bottom with a "select all" box (every post the query matches, loaded or not); Escape or Clear unticks them all.
 *
 * This component owns the first window, which stands for the whole list. While a changed query's first
 * window loads, the previous list stays on screen, faded. The rows themselves are in {@link GridRows},
 * keyed by the query: a new list starts at the top, and its rows never ask for windows at the old scroll
 * position. (It also has to be a child: `usePostsWindow` refetches the lists on screen after the query
 * changed, and by the time its effect runs the child's windows of the old query must have let go.)
 */
export function LibraryGrid({ query, filtered, onClearFilters, onShowAll, revealRef }: LibraryGridProps) {
  const first = usePostsWindow(query, 0, { keepPrevious: true });
  const listKey = serializeLibraryQuery(query).toString();
  // Here rather than in the rows, which are rebuilt for every new list and would fetch the labels again.
  const labelList = useLabels().data;
  const labels = useMemo(() => new Map((labelList ?? []).map((l) => [l.id, l])), [labelList]);

  if (first.isError && !first.data) return <LoadFailed message={errorMessage(first.error)} onRetry={() => void first.refetch()} />;
  if (first.data?.total === 0 && !first.isPlaceholderData)
    return <EmptyLibrary query={query} filtered={filtered} onClearFilters={onClearFilters} onShowAll={onShowAll} />;
  return (
    <GridRows key={listKey} query={query} first={first.data} stale={first.isPlaceholderData} labels={labels} revealRef={revealRef} />
  );
}

type GridRowsProps = {
  query: LibraryQuery;
  /** The first window; undefined until it has loaded. */
  first: PostsPage | undefined;
  /** `first` is the previous query's, kept until this query's arrives. */
  stale: boolean;
  labels: ReadonlyMap<number, Label>;
  revealRef: RevealRef;
};

function GridRows({ query, first, stale, labels, revealRef }: GridRowsProps) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const width = useContentWidth(scroller);
  const { columns, gap, rowHeight } = useMemo(() => gridMetrics(width), [width]);

  const total = first?.total;
  const groups = first?.groups;
  const [collapsed, toggleCollapsed] = useCollapsedGroups(query.group);
  // Nothing is laid out until the width is known (it is measured before the first paint).
  const rows = useMemo(
    () =>
      width === 0
        ? []
        : libraryRows({ total: total ?? LOADING_ROWS * columns, columns, groups, collapsed }),
    [width, total, columns, groups, collapsed],
  );
  const headers = useMemo(() => headerIndexes(rows), [rows]);
  const headerSize = GROUP_HEADER_HEIGHT + gap;
  // Which posts are ticked. This state belongs to one list: GridRows is rebuilt when the query changes.
  const { selection, count, state, toggleSelected, toggleAll, clearSelection } = useListSelection({ rows, query, total });
  const selecting = count > 0 && total !== undefined;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: (i) => (rows[i]?.kind === 'header' ? headerSize : rowHeight),
    // A new key function for new rows: the virtualizer then lays them out afresh (a group collapsed or expanded).
    getItemKey: useCallback((i: number) => rows[i]?.key ?? i, [rows]),
    // The header of the group at the top stays rendered (and sticks) however far its group has scrolled.
    rangeExtractor: useCallback(
      (range: Range) => withHeader(defaultRangeExtractor(range), activeHeader(headers, range.startIndex)),
      [headers],
    ),
    overscan: 4,
    paddingStart: GRID_PADDING,
    // While posts are ticked the last row can scroll up clear of the bulk bar floating over the bottom.
    paddingEnd: GRID_PADDING - gap + (selecting ? GRID_BAR_SPACE : 0),
    // A row scrolled to comes to rest below the sticky header, not behind it.
    scrollPaddingStart: headers.length > 0 ? headerSize : 0,
  });
  // Row sizes are remembered by the virtualizer; they change when the window is resized.
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight]);
  // Scrolls the row a post is in into view, if it is not (the post popup asks when it closes on another post).
  useRegisterReveal(
    revealRef,
    useCallback(
      (index) => {
        const row = rowOfItem(rows, index);
        if (row >= 0) virtualizer.scrollToIndex(row, { align: 'auto' });
      },
      [virtualizer, rows],
    ),
  );

  const items = virtualizer.getVirtualItems();
  const onToggle = useStuckHeaderToggle(virtualizer, rows, 0, toggleCollapsed);
  // Where the last header placed so far ends, in the flow of the list (see headerPlacement).
  let flowEnd = 0;
  // The windows other than the first that the posts in view fall in.
  const { postAt, failedWindows } = useListWindows({
    query,
    first,
    stale,
    scrolling: virtualizer.isScrolling,
    range: items.length > 0 ? itemSpans(rows, items.map((item) => item.index)) : null,
  });

  const { search } = useLocation();
  const { mutate } = useUpdatePost();
  const toggleWatched = useCallback((post: PostCard) => mutate({ postId: post.id, watched: !post.watched }), [mutate]);
  // In the Watched view every post is watched: fading them all back would tell nothing apart.
  const dimWatched = query.view !== 'watched';

  // Escape unticks everything, but never while it means something else: closing an open picker, question, post or
  // sheet (each a dialog; their own listeners may run after this one, so their marking it used cannot be relied on), or
  // leaving a field being typed in.
  useEffect(() => {
    if (!selecting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('input:not([type=checkbox]), textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"]')) return;
      clearSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selecting, clearSelection]);

  return (
    // The container is not the scroller, so the bulk bar floats over the grid instead of scrolling with it.
    <div className="absolute inset-0">
      {/* Tells a screen reader how many posts are ticked as they are ticked. It stays in the page, empty when nothing is
          ticked: a live region that appears together with its text is often not read. */}
      <div role="status" aria-live="polite" className="sr-only">
        {total === undefined ? '' : selectionSummary(selection, total)}
      </div>
      <div ref={setScroller} className="absolute inset-0 overflow-y-auto" style={{ paddingInline: GRID_PADDING }}>
        <div
          role="list"
          aria-label="Saved posts"
          aria-busy={total === undefined || stale}
          // flow-root: the group headers' top margins (their places in the list) stay inside the list.
          className={`relative flow-root motion-safe:transition-opacity ${stale ? 'opacity-60' : ''}`}
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            if (row.kind === 'header') {
              const style = headerPlacement(item.start, flowEnd, 0, item.size - gap);
              flowEnd = item.start + (item.size - gap);
              return (
                <GroupHeader
                  key={item.key}
                  group={row.group}
                  collapsed={row.collapsed}
                  onToggle={onToggle}
                  className="bg-canvas"
                  style={style}
                />
              );
            }
            return (
              <div
                key={item.key}
                role="presentation"
                className="absolute inset-x-0 top-0 grid"
                style={{
                  height: item.size - gap,
                  transform: `translateY(${item.start}px)`,
                  gap,
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                }}
              >
                {Array.from({ length: row.end - row.start }, (_, col) => {
                  const index = row.start + col;
                  const post = postAt(index);
                  return post ? (
                    <PostTile
                      key={post.id}
                      post={post}
                      search={search}
                      labels={labels}
                      onToggleWatched={toggleWatched}
                      dimWatched={dimWatched}
                      index={index}
                      selected={isSelected(selection, post.id)}
                      selecting={selecting}
                      onToggleSelected={stale ? undefined : toggleSelected}
                    />
                  ) : (
                    <TileSkeleton key={`empty-${index}`} />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {selecting && (
        <GridSelectionBar
          selection={selection}
          state={state}
          query={query}
          total={total}
          onToggleAll={toggleAll}
          onClear={clearSelection}
          inert={stale}
        />
      )}
      {failedWindows.length > 0 && (
        <WindowsFailed raised={selecting} onRetry={() => failedWindows.forEach((w) => void w.refetch())} />
      )}
    </div>
  );
}
