import type { PostGroup } from '../../../shared/types.ts';

/** A group header's height (px) in the grid and the list: room for one line, and a touch-sized button on a phone. */
export const GROUP_HEADER_HEIGHT = 44;

/** A row of posts: the item indexes `start` (inclusive) to `end` (exclusive) of the list's snapshot. */
export type ItemRow = { kind: 'items'; key: string; start: number; end: number };
/** A group's header (G4); `collapsed` folds the group to the header alone (G5). */
export type HeaderRow = { kind: 'header'; key: string; group: PostGroup; collapsed: boolean };
export type LibraryRow = ItemRow | HeaderRow;

/** The posts in view, as the first and last item index (inclusive). */
export type Span = { first: number; last: number };

type RowsInput = {
  /** How many posts the list has. */
  total: number;
  /** Posts to a row: the grid's columns, 1 for the list. */
  columns: number;
  /** The list's groups from its snapshot (`GET /api/posts/ids`); none, or empty, is an ungrouped list. */
  groups?: readonly PostGroup[];
  /** The keys of the groups folded to their header. */
  collapsed: ReadonlySet<string>;
};

/**
 * The rows the virtualised grid and list lay out. Ungrouped, the posts in rows of `columns`. Grouped, each group is a
 * header and then its posts in rows of their own (a group never shares a row with the next), or the header alone
 * while it is collapsed. Collapsing is only what is shown: the posts keep their place in the list (its indexes), so
 * Prev/Next, Triage, select-all and the counts still cover every post.
 */
export function libraryRows({ total, columns, groups, collapsed }: RowsInput): LibraryRow[] {
  const rows: LibraryRow[] = [];
  const items = (from: number, to: number) => {
    for (let start = from; start < to; start += columns)
      rows.push({ kind: 'items', key: `i${start}`, start, end: Math.min(start + columns, to) });
  };
  if (!groups || groups.length === 0) {
    items(0, total);
    return rows;
  }
  for (const group of groups) {
    const folded = collapsed.has(group.key);
    rows.push({ kind: 'header', key: `g${group.key}`, group, collapsed: folded });
    if (!folded) items(group.start, Math.min(group.start + group.count, total));
  }
  return rows;
}

/** The row post `index` is on, or its group's header while the group is collapsed; -1 when it is in no row. */
export function rowOfItem(rows: readonly LibraryRow[], index: number): number {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === 'items' ? index >= row.start && index < row.end : row.collapsed && index >= row.group.start && index < row.group.start + row.group.count)
      return i;
  }
  return -1;
}

/** The indexes of the header rows, in order. */
export const headerIndexes = (rows: readonly LibraryRow[]): number[] =>
  rows.flatMap((row, i) => (row.kind === 'header' ? [i] : []));

/**
 * The header of the group at the top while `firstInView` is the first row in view: the last one at or above it; -1 for
 * none. It stays rendered, however far its group has scrolled, so it can stick.
 */
export function activeHeader(headers: readonly number[], firstInView: number): number {
  let lo = 0;
  let hi = headers.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headers[mid] <= firstInView) {
      found = headers[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * The posts on the rows `indexes` (in order), as spans of item indexes: rows that follow on in the list make one
 * span. A collapsed group between two rows in view splits them, so its posts' windows are not fetched.
 */
export function itemSpans(rows: readonly LibraryRow[], indexes: readonly number[]): Span[] {
  const spans: Span[] = [];
  for (const i of indexes) {
    const row = rows[i];
    if (row?.kind !== 'items') continue;
    const last = spans.at(-1);
    if (last && last.last + 1 === row.start) last.last = row.end - 1;
    else spans.push({ first: row.start, last: row.end - 1 });
  }
  return spans;
}

