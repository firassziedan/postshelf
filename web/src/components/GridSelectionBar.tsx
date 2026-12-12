import { useEffect, useRef } from 'react';
import type { LibraryQuery } from '../../../shared/types.ts';
import type { Selection, SelectionState } from '../state/selection.ts';
import { BulkBar } from './BulkBar.tsx';

/** How much room the bar takes at the bottom of the grid, so the last row can scroll up clear of it. */
export const GRID_BAR_SPACE = 80;

type GridSelectionBarProps = {
  selection: Selection;
  /** Whether none, some or all of the matching posts are ticked. */
  state: SelectionState;
  query: LibraryQuery;
  /** How many posts the query matches. */
  total: number;
  onToggleAll: () => void;
  onClear: () => void;
  /** The grid below is the previous query's (its first window is loading): acting on it would mean the wrong posts. */
  inert: boolean;
};

/**
 * The grid's bulk bar: while posts are ticked it floats at the bottom of the grid, over the tiles (the sticky group
 * headers keep the top), with a "select all" box before the list's bulk actions. Ticking the box selects every post the
 * query matches, not only the tiles loaded; it is half-ticked when only some are. Phone safe areas are kept clear.
 */
export function GridSelectionBar({ selection, state, query, total, onToggleAll, onClear, inert }: GridSelectionBarProps) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === 'some';
  }, [state]);

  return (
    <div
      inert={inert}
      className="pointer-events-none absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 flex justify-center ps-3 pe-3"
    >
      <div className="pointer-events-auto flex w-full max-w-5xl min-w-0 items-center gap-2 rounded-2xl border border-accent/40 bg-[color-mix(in_oklab,var(--accent)_10%,var(--surface))] ps-2 pe-1.5 py-1.5 shadow-float">
        <label className="grid size-8 shrink-0 cursor-pointer place-items-center tap-target">
          <input
            ref={box}
            type="checkbox"
            checked={state === 'all'}
            onChange={onToggleAll}
            aria-label={`Select all ${total.toLocaleString()} posts`}
            className="size-4 cursor-pointer accent-accent"
          />
        </label>
        <BulkBar selection={selection} query={query} total={total} onClear={onClear} className="flex-1" />
      </div>
    </div>
  );
}
