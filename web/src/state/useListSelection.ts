import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { LibraryQuery } from '../../../shared/types.ts';
import { postIdsOptions } from '../api/hooks.ts';
import type { LibraryRow } from '../lib/groupRows.ts';
import { rangeIds } from '../lib/rowRange.ts';
import { emptySelection, isSelected, selectAll, selectedCount, selectionState, setMany, toggle } from './selection.ts';
import type { Selection, SelectionState } from './selection.ts';

type ListSelectionOptions = {
  /** The rows on screen (the list's or the grid's): a shift-click range skips the posts of a collapsed group. */
  rows: readonly LibraryRow[];
  query: LibraryQuery;
  /** How many posts the query matches; unknown while the first window loads. */
  total: number | undefined;
  /**
   * Where keyboard focus goes when the selection is cleared and focus fell to the page with the bar that went away (the
   * list's header checkbox); the page's main area when there is none, or it cannot take focus.
   */
  focusAfterClear?: RefObject<HTMLElement | null>;
};

export type ListSelection = {
  selection: Selection;
  /** How many posts are ticked. */
  count: number;
  /** Whether none, some or all of the matching posts are ticked: what a "select all" box shows. */
  state: SelectionState;
  /**
   * Ticks or unticks post `id`. With its item `index` and `range` (Shift held), every shown post from the one ticked
   * last to this one takes the state this one moves to; without an index, only this one changes.
   */
  toggleSelected: (id: number, index: number | null, range: boolean) => void;
  /** Ticks every post the query matches, or unticks them all when all are ticked. */
  toggleAll: () => void;
  /** Unticks everything (an action went through, or Clear), keeping keyboard focus off the page top. */
  clearSelection: () => void;
};

/**
 * Which posts of one library list are ticked, for the list and the grid alike. The state belongs to one list: the
 * views rebuild the component that calls this when the query changes, so a new list starts with nothing ticked.
 * `toggleSelected` and `clearSelection` stay the same function for the life of the list, so memoised rows and tiles
 * do not re-render on every tick.
 */
export function useListSelection({ rows, query, total, focusAfterClear }: ListSelectionOptions): ListSelection {
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const count = total === undefined ? 0 : selectedCount(selection, total);
  const state = total === undefined ? 'none' : selectionState(selection, total);

  // Where a shift-click range starts: the item index of the post clicked last (null until one is, and after a clear).
  const anchor = useRef<number | null>(null);
  // What a click reads, kept here so that the callback stays the same and the memoised rows do not re-render on a tick.
  const latest = useRef({ selection, rows, query });
  useEffect(() => {
    latest.current = { selection, rows, query };
  });
  const qc = useQueryClient();
  const toggleSelected = useCallback(
    (id: number, index: number | null, range: boolean) => {
      const { selection: current, rows: shown, query: q } = latest.current;
      const from = anchor.current;
      if (index === null) {
        setSelection((s) => toggle(s, id));
        return;
      }
      anchor.current = index;
      // The list's snapshot has every id in order (the windows are slices of it), so a range can take in posts whose
      // window has not loaded. It is cached as long as the list is on screen; without it, the click ticks the one post.
      const ids = range && from !== null ? qc.getQueryData(postIdsOptions(q).queryKey)?.ids : undefined;
      if (ids === undefined || from === null) {
        setSelection((s) => toggle(s, id));
        return;
      }
      // Every post in the range takes the state the clicked one moves to, skipping the posts of a collapsed group.
      const on = !isSelected(current, id);
      const covered = rangeIds(shown, ids, from, index);
      setSelection((s) => setMany(s, covered, on));
    },
    [qc],
  );
  const toggleAll = () => {
    anchor.current = null;
    setSelection(state === 'all' ? emptySelection() : selectAll());
  };

  // The bulk bar (and its Clear button) goes away when the selection is cleared, taking keyboard focus with it: put it
  // on `focusAfterClear` instead of letting it fall to the page top. Only if it did fall: a bulk action can finish after
  // the user has moved on (to the search box, say), and focus must not be taken from there.
  const refocus = useRef(false);
  const clearSelection = useCallback(() => {
    refocus.current = true;
    anchor.current = null;
    setSelection(emptySelection());
  }, []);
  useEffect(() => {
    if (!refocus.current || count !== 0) return;
    refocus.current = false;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    focusAfterClear?.current?.focus({ preventScroll: true });
    // On a phone the list's header, checkbox and all, is hidden again once nothing is ticked: the page's main area then.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
  }, [count, focusAfterClear]);

  return { selection, count, state, toggleSelected, toggleAll, clearSelection };
}
