import type { LibraryRow } from './groupRows.ts';

/**
 * The item indexes from `a` to `b` (both included, in either order) that are on a row the list shows: a shift-click
 * range. Built from the rows rather than as a plain run of numbers, so the posts of a collapsed group in between,
 * which are in no row, are left out: a range must never tick posts the user cannot see.
 */
export function shownIndexesBetween(rows: readonly LibraryRow[], a: number, b: number): number[] {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const indexes: number[] = [];
  for (const row of rows) {
    if (row.kind !== 'items' || row.end <= lo || row.start > hi) continue;
    for (let i = Math.max(row.start, lo); i < Math.min(row.end, hi + 1); i++) indexes.push(i);
  }
  return indexes;
}

/**
 * The ids of the posts a shift-click from item `a` to item `b` covers, read from the list's snapshot `ids` (its windows
 * are slices of the snapshot, so an item index is a place in it). Posts not loaded on screen yet are included: the
 * snapshot has every id.
 */
export const rangeIds = (rows: readonly LibraryRow[], ids: readonly number[], a: number, b: number): number[] =>
  shownIndexesBetween(rows, a, b).flatMap((i) => (ids[i] === undefined ? [] : [ids[i]]));
