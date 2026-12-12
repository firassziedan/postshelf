import type { BulkSelector, LibraryQuery } from '../../../shared/types.ts';

/**
 * Which posts are ticked. `ids` lists them one by one; `all` means every post the library query matches
 * except the unticked `excluded` ones, so "select all" works over thousands of posts that were never loaded.
 * Values are never changed in place: every update returns a new selection.
 */
export type Selection =
  | { mode: 'ids'; ids: ReadonlySet<number> }
  | { mode: 'all'; excluded: ReadonlySet<number> };

export const emptySelection = (): Selection => ({ mode: 'ids', ids: new Set() });

export const selectAll = (): Selection => ({ mode: 'all', excluded: new Set() });

const flip = (set: ReadonlySet<number>, id: number): Set<number> => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

export function toggle(sel: Selection, id: number): Selection {
  return sel.mode === 'ids'
    ? { mode: 'ids', ids: flip(sel.ids, id) }
    : { mode: 'all', excluded: flip(sel.excluded, id) };
}

/**
 * Ticks (`on`) or unticks every post in `ids`, whatever each was before: a shift-click range takes the state the
 * clicked box moves to. In select-all mode that is taking them off (or putting them on) the unticked list.
 */
export function setMany(sel: Selection, ids: Iterable<number>, on: boolean): Selection {
  if (sel.mode === 'ids') {
    const next = new Set(sel.ids);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return { mode: 'ids', ids: next };
  }
  const excluded = new Set(sel.excluded);
  for (const id of ids) {
    if (on) excluded.delete(id);
    else excluded.add(id);
  }
  return { mode: 'all', excluded };
}

export const isSelected = (sel: Selection, id: number): boolean =>
  sel.mode === 'ids' ? sel.ids.has(id) : !sel.excluded.has(id);

/** `total` is how many posts the current query matches. */
export const selectedCount = (sel: Selection, total: number): number =>
  sel.mode === 'ids' ? sel.ids.size : Math.max(0, total - sel.excluded.size);

export type SelectionState = 'none' | 'some' | 'all';

/** How much of the `total` posts are ticked: what the header checkbox shows (unticked, half-ticked, ticked). */
export function selectionState(sel: Selection, total: number): SelectionState {
  const count = selectedCount(sel, total);
  return count === 0 ? 'none' : count >= total ? 'all' : 'some';
}

/** "2 selected", "All 620 selected" in select-all mode, and "" when nothing is: the bulk bar's text and what a screen reader is told. */
export function selectionSummary(sel: Selection, total: number): string {
  const count = selectedCount(sel, total);
  if (count === 0) return '';
  return sel.mode === 'all' ? `All ${count.toLocaleString()} selected` : `${count.toLocaleString()} selected`;
}

/** From this many ticked posts a one-click bulk action (mark watched or not, download, trash or restore) asks first. */
export const CONFIRM_AT = 50;

/**
 * Whether a bulk action that runs on one click should ask first: by how many posts it would touch, not by how they
 * were ticked. A select-all over a three-post search needs no question; sixty rows ticked by hand do, and so does the
 * whole unwatched backlog, whose watched dates (or place in the queue) a slip of the mouse would otherwise change.
 */
export const needsConfirm = (sel: Selection, total: number): boolean => selectedCount(sel, total) >= CONFIRM_AT;

const ascending = (ids: ReadonlySet<number>): number[] => [...ids].sort((a, b) => a - b);

/**
 * What to send to the bulk endpoint. Call it when the user acts, with the query on screen at that moment:
 * a select-all selector carries the whole query (never part of it), and the server finds the matching
 * posts then, minus the unticked ones.
 */
export const toSelector = (sel: Selection, query: LibraryQuery): BulkSelector =>
  sel.mode === 'ids' ? { ids: ascending(sel.ids) } : { query, excludeIds: ascending(sel.excluded) };
