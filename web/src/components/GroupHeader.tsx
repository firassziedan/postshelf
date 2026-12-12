import type { Virtualizer } from '@tanstack/react-virtual';
import { useCallback } from 'react';
import type { CSSProperties } from 'react';
import type { PostGroup } from '../../../shared/types.ts';
import type { LibraryRow } from '../lib/groupRows.ts';

type GroupHeaderProps = {
  group: PostGroup;
  collapsed: boolean;
  /** Collapses the group, or expands it: called with its key. */
  onToggle: (key: string) => void;
  /** The grid's or the list's own look (background, padding, border). */
  className?: string;
  /** Where the virtualizer puts it, and its height. */
  style?: CSSProperties;
};

/**
 * The header of a group in the grouped grid or list (G4, G5): its label and how many posts it has ("October 2026 ·
 * 1,204"), an `<h2>` in reading order. The whole header is the button that folds the group to the header alone, and
 * says whether it is open (`aria-expanded`). The label is `dir="auto"`, so an account name in Arabic reads in its own
 * direction. A list item, since it sits in the list of posts.
 */
export function GroupHeader({ group, collapsed, onToggle, className = '', style }: GroupHeaderProps) {
  return (
    <div role="listitem" className={`z-10 flex items-center ${className}`} style={style}>
      <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-tight text-fg">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => onToggle(group.key)}
          className="flex w-full min-w-0 items-center gap-2 rounded-lg py-1.5 ps-1.5 pe-2 text-start hover:bg-raised/70 tap-target"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className={`size-4 shrink-0 text-muted motion-safe:transition-transform ${collapsed ? 'rtl:-scale-x-100' : 'rotate-90'}`}
            fill="currentColor"
          >
            <path d="M7 4.5 13.5 10 7 15.5z" />
          </svg>
          <bdi dir="auto" className="min-w-0 truncate">
            {group.label}
          </bdi>
          <span className="sr-only">, </span>
          <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-xs font-medium tabular-nums text-muted">
            {group.count.toLocaleString('en-GB')}
          </span>
          <span className="sr-only">{group.count === 1 ? ' post' : ' posts'}</span>
        </button>
      </h2>
    </div>
  );
}

/** The rows to render (the virtualizer's `indexes`, in order) and the sticky header `active` with them, if it is not. */
export const withHeader = (indexes: number[], active: number): number[] =>
  active < 0 || indexes.includes(active) ? indexes : [active, ...indexes];

/**
 * Where a header goes: every header is in the flow of the list (the rows are not), at its place `start` (px from the
 * top of the list) by its top margin, past `flowEnd`, where the header before it in the page ends (0 for the first).
 * It is sticky, `top` px from the top of the scrolling area (under the list's own header in the list, at the top in the
 * grid), so the header of the group at the top stays in sight while its group scrolls, and the next one, later in the
 * page, slides over it and takes its place. The list around them must be `flow-root`, so the margins stay inside it.
 */
export const headerPlacement = (start: number, flowEnd: number, top: number, height: number): CSSProperties => ({
  position: 'sticky',
  top,
  marginTop: start - flowEnd,
  height,
});

/**
 * Collapsing or expanding a group from its header. When that header is stuck (its group scrolled under it), the list
 * first scrolls back to the header's own place: the rows below it then fold up under it, instead of the page landing
 * in the middle of later groups, and the header (with keyboard focus on it) stays where it was.
 */
export function useStuckHeaderToggle(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  rows: readonly LibraryRow[],
  /** How far below the top of the scrolling area the headers stick (px). */
  top: number,
  toggle: (key: string) => void,
): (key: string) => void {
  return useCallback(
    (key: string) => {
      const index = rows.findIndex((row) => row.kind === 'header' && row.group.key === key);
      const start = virtualizer.measurementsCache[index]?.start;
      if (start !== undefined && (virtualizer.scrollOffset ?? 0) > start - top) virtualizer.scrollToOffset(Math.max(0, start - top));
      toggle(key);
    },
    [virtualizer, rows, top, toggle],
  );
}
