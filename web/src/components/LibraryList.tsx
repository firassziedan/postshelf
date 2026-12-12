import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import type { Range } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import type { Folder, Label, LibraryQuery, PostCard } from '../../../shared/types.ts';
import { useFolders, useLabels, usePostsWindow, useUpdatePost } from '../api/hooks.ts';
import type { PostsPage } from '../api/hooks.ts';
import { useListWindows } from '../api/useListWindows.ts';
import { activeHeader, GROUP_HEADER_HEIGHT, headerIndexes, itemSpans, libraryRows, rowOfItem } from '../lib/groupRows.ts';
import { listMetrics } from '../lib/listMetrics.ts';
import { errorMessage } from '../queryClient.ts';
import { useCollapsedGroups } from '../state/collapsedGroups.ts';
import { useIsPhone } from '../state/useIsPhone.ts';
import { useRegisterReveal } from '../state/useRevealPost.ts';
import type { RevealRef } from '../state/useRevealPost.ts';
import { isSelected, selectionSummary } from '../state/selection.ts';
import { useListSelection } from '../state/useListSelection.ts';
import { BulkBar } from './BulkBar.tsx';
import { GroupHeader, headerPlacement, useStuckHeaderToggle, withHeader } from './GroupHeader.tsx';
import { EmptyLibrary, LoadFailed, WindowsFailed } from './LibraryMessage.tsx';
import { ListHeader } from './ListHeader.tsx';
import { ListRow, ListRowSkeleton } from './ListRow.tsx';

/** Rows of placeholders shown before the first window has arrived. */
const LOADING_ROWS = 12;

type LibraryListProps = {
  query: LibraryQuery;
  /** Whether anything besides the view and sort is filtering the list; the empty state offers to clear it. */
  filtered: boolean;
  onClearFilters: () => void;
  /** Widens the view to All, keeping the search and filters; the empty state offers it while the view narrows the list. */
  onShowAll?: () => void;
  /** Filled with how to scroll a post into view, for as long as the list is shown (the post popup asks on closing). */
  revealRef: RevealRef;
};

const byId = <T extends { id: number }>(items: readonly T[] | undefined): ReadonlyMap<number, T> =>
  new Map((items ?? []).map((item) => [item.id, item]));

/**
 * The library as a dense list for organizing many posts at once: one fixed-height row per post (taller on a phone,
 * where the column names are hidden; see listMetrics), a checkbox on each (a shift-click ticks or unticks every post
 * from the box clicked last to this one), and a "select all" box that ticks every post the query matches (thousands,
 * never loaded or listed in the browser: the selection is "this query minus these unticked posts" and the server
 * resolves it when an action runs). The ticked posts get a bulk bar in place of the column names.
 *
 * Like the grid, this owns the first window (the whole list's total) and keeps the previous list on screen,
 * faded and inert, while a changed query's first window loads. The rows are in {@link ListRows}, keyed by the
 * query, so a new list starts at the top with nothing ticked.
 */
export function LibraryList({ query, filtered, onClearFilters, onShowAll, revealRef }: LibraryListProps) {
  const first = usePostsWindow(query, 0, { keepPrevious: true });
  const listKey = serializeLibraryQuery(query).toString();
  // Here rather than in the rows, which are rebuilt for every new list and would fetch these again.
  const labelList = useLabels().data;
  const folderList = useFolders().data;
  const labels = useMemo(() => byId<Label>(labelList), [labelList]);
  const folders = useMemo(() => byId<Folder>(folderList), [folderList]);

  if (first.isError && !first.data) return <LoadFailed message={errorMessage(first.error)} onRetry={() => void first.refetch()} />;
  if (first.data?.total === 0 && !first.isPlaceholderData)
    return <EmptyLibrary query={query} filtered={filtered} onClearFilters={onClearFilters} onShowAll={onShowAll} />;
  return (
    <ListRows
      key={listKey}
      query={query}
      first={first.data}
      stale={first.isPlaceholderData}
      labels={labels}
      folders={folders}
      revealRef={revealRef}
    />
  );
}

type ListRowsProps = {
  query: LibraryQuery;
  /** The first window; undefined until it has loaded. */
  first: PostsPage | undefined;
  /** `first` is the previous query's, kept until this query's arrives. */
  stale: boolean;
  labels: ReadonlyMap<number, Label>;
  folders: ReadonlyMap<number, Folder>;
  revealRef: RevealRef;
};

function ListRows({ query, first, stale, labels, folders, revealRef }: ListRowsProps) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const total = first?.total;
  const groups = first?.groups;
  const [collapsed, toggleCollapsed] = useCollapsedGroups(query.group);
  const rows = useMemo(
    () => libraryRows({ total: total ?? LOADING_ROWS, columns: 1, groups, collapsed }),
    [total, groups, collapsed],
  );
  // Which posts are ticked. This state belongs to one list: ListRows is rebuilt when the query changes. Focus goes back
  // to the header checkbox when the bulk bar goes away.
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const { selection, count, state, toggleSelected, toggleAll, clearSelection } = useListSelection({
    rows,
    query,
    total,
    focusAfterClear: headerCheckbox,
  });
  const { rowHeight, headerHeight } = listMetrics({ phone: useIsPhone(), ticking: count > 0 });
  const headers = useMemo(() => headerIndexes(rows), [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: (i) => (rows[i]?.kind === 'header' ? GROUP_HEADER_HEIGHT : rowHeight),
    // A new key function for new rows: the virtualizer then lays them out afresh (a group collapsed or expanded).
    getItemKey: useCallback((i: number) => rows[i]?.key ?? i, [rows]),
    // The header of the group at the top stays rendered (and sticks) however far its group has scrolled.
    rangeExtractor: useCallback(
      (range: Range) => withHeader(defaultRangeExtractor(range), activeHeader(headers, range.startIndex)),
      [headers],
    ),
    overscan: 12,
    // The header sits above the rows inside the scrolling area.
    scrollMargin: headerHeight,
    // And it stays on screen while they scroll (with a group's header under it), so a row scrolled to must come to
    // rest below them, not behind them.
    scrollPaddingStart: headerHeight + (headers.length > 0 ? GROUP_HEADER_HEIGHT : 0),
  });
  // The rows' sizes it has kept are of the old height once the page crosses `md` (a window resized, a phone turned).
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight]);
  // Scrolls a post's row into view, if it is not (the post popup asks when it closes on another post).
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

  // The windows other than the first that the posts in view fall in.
  const items = virtualizer.getVirtualItems();
  const onToggle = useStuckHeaderToggle(virtualizer, rows, headerHeight, toggleCollapsed);
  // Where the last header placed so far ends, in the flow of the list (see headerPlacement).
  let flowEnd = 0;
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
  // In the Watched view every post is watched: marking them all would tell nothing apart.
  const dimWatched = query.view !== 'watched';

  return (
    // The container is not the scroller: its containment would make a fixed banner scroll with the rows.
    <div className="@container absolute inset-0">
      {/* Tells a screen reader how many posts are ticked as they are ticked (the bulk bar is plain text). It stays in
          the page, empty when nothing is ticked: a live region that appears together with its text is often not read. */}
      <div role="status" aria-live="polite" className="sr-only">
        {total === undefined ? '' : selectionSummary(selection, total)}
      </div>
      <div ref={setScroller} className="absolute inset-0 overflow-y-auto">
        <ListHeader
          state={state}
          total={total}
          onToggleAll={toggleAll}
          checkbox={headerCheckbox}
          // While the previous list is shown for a new query, ticking or acting on it would mean the wrong posts.
          inert={stale}
          bar={
            count > 0 && total !== undefined ? (
              <BulkBar selection={selection} query={query} total={total} onClear={clearSelection} />
            ) : undefined
          }
        />
        <div
          role="list"
          aria-label="Saved posts"
          aria-busy={total === undefined || stale}
          inert={stale}
          // flow-root: the group headers' top margins (their places in the list) stay inside the list.
          className={`relative flow-root motion-safe:transition-opacity ${stale ? 'opacity-60' : ''}`}
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            // Where the row sits in the list, which starts below the list's header.
            const top = item.start - headerHeight;
            if (row.kind === 'header') {
              const style = headerPlacement(top, flowEnd, headerHeight, item.size);
              flowEnd = top + item.size;
              return (
                <GroupHeader
                  key={item.key}
                  group={row.group}
                  collapsed={row.collapsed}
                  onToggle={onToggle}
                  className="border-b border-line bg-surface ps-2 pe-3"
                  style={style}
                />
              );
            }
            const post = postAt(row.start);
            return post ? (
              <ListRow
                key={item.key}
                post={post}
                top={top}
                height={rowHeight}
                selected={isSelected(selection, post.id)}
                search={search}
                labels={labels}
                folders={folders}
                index={row.start}
                onToggleSelected={toggleSelected}
                onToggleWatched={toggleWatched}
                dimWatched={dimWatched}
              />
            ) : (
              <ListRowSkeleton key={item.key} top={top} height={rowHeight} />
            );
          })}
        </div>
      </div>
      {failedWindows.length > 0 && <WindowsFailed onRetry={() => failedWindows.forEach((w) => void w.refetch())} />}
    </div>
  );
}
