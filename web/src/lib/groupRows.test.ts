import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PostGroup } from '../../../shared/types.ts';
import { activeHeader, headerIndexes, itemSpans, libraryRows, rowOfItem } from './groupRows.ts';

// The row model of the grouped library (G4, G5): the virtualised grid and list lay out these rows, a header per group
// and the group's posts in rows of N columns under it, each group starting on a row of its own.

const groups: PostGroup[] = [
  { key: '2026-10', label: 'October 2026', count: 5, start: 0 },
  { key: '2026-09', label: 'September 2026', count: 2, start: 5 },
  { key: '', label: 'Not synced yet', count: 3, start: 7 },
];
const none = new Set<string>();
const shape = (rows: ReturnType<typeof libraryRows>) =>
  rows.map((r) => (r.kind === 'header' ? `h:${r.group.label}${r.collapsed ? ' (collapsed)' : ''}` : `${r.start}-${r.end}`));

test('without groups the posts are rows of N columns, the last one short', () => {
  assert.deepEqual(shape(libraryRows({ total: 7, columns: 3, collapsed: none })), ['0-3', '3-6', '6-7']);
  assert.deepEqual(shape(libraryRows({ total: 7, columns: 3, groups: [], collapsed: none })), ['0-3', '3-6', '6-7']);
  assert.deepEqual(shape(libraryRows({ total: 3, columns: 1, collapsed: none })), ['0-1', '1-2', '2-3']);
  assert.deepEqual(libraryRows({ total: 0, columns: 4, collapsed: none }), []);
});

test('each group is a header, then its posts in rows that start afresh: a group never shares a row', () => {
  assert.deepEqual(shape(libraryRows({ total: 10, columns: 3, groups, collapsed: none })), [
    'h:October 2026',
    '0-3',
    '3-5',
    'h:September 2026',
    '5-7',
    'h:Not synced yet',
    '7-10',
  ]);
  // The list is one column: a row per post.
  assert.deepEqual(shape(libraryRows({ total: 10, columns: 1, groups: groups.slice(1, 2), collapsed: none })), [
    'h:September 2026',
    '5-6',
    '6-7',
  ]);
});

test('a collapsed group is its header alone; the "" key of posts with no value is a key like any other', () => {
  const rows = libraryRows({ total: 10, columns: 3, groups, collapsed: new Set(['2026-10', '']) });
  assert.deepEqual(shape(rows), ['h:October 2026 (collapsed)', 'h:September 2026', '5-7', 'h:Not synced yet (collapsed)']);
  // Row keys are unique and stable for React and the virtualizer.
  const keys = libraryRows({ total: 10, columns: 3, groups, collapsed: none }).map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('a post is found on its row, or on its group header while the group is collapsed', () => {
  const rows = libraryRows({ total: 10, columns: 3, groups, collapsed: new Set(['2026-09']) });
  // h:Oct, 0-3, 3-5, h:Sep (collapsed), h:Not synced, 7-10
  assert.equal(rowOfItem(rows, 0), 1);
  assert.equal(rowOfItem(rows, 4), 2);
  assert.equal(rowOfItem(rows, 6), 3);
  assert.equal(rowOfItem(rows, 9), 5);
  assert.equal(rowOfItem(rows, 42), -1);
  assert.equal(rowOfItem(libraryRows({ total: 7, columns: 3, collapsed: none }), 6), 2);
});

test('the header kept rendered to stick is the last one at or above the first row in view', () => {
  const rows = libraryRows({ total: 10, columns: 3, groups, collapsed: none });
  const headers = headerIndexes(rows);
  assert.deepEqual(headers, [0, 3, 5]);
  assert.equal(activeHeader(headers, 0), 0);
  assert.equal(activeHeader(headers, 2), 0);
  assert.equal(activeHeader(headers, 3), 3);
  assert.equal(activeHeader(headers, 4), 3);
  assert.equal(activeHeader(headers, 6), 5);
  assert.equal(activeHeader([], 6), -1);
  assert.equal(activeHeader([2], 1), -1);
});

test('the posts in view are the spans of the rows shown: a collapsed group between them is not fetched', () => {
  const rows = libraryRows({ total: 10, columns: 3, groups, collapsed: new Set(['2026-09']) });
  // h:Oct, 0-3, 3-5, h:Sep (collapsed), h:Not synced, 7-10
  assert.deepEqual(itemSpans(rows, [0, 1, 2, 3, 4, 5]), [
    { first: 0, last: 4 },
    { first: 7, last: 9 },
  ]);
  assert.deepEqual(itemSpans(rows, [3, 4]), []);
  // Rows next to each other in the list make one span.
  assert.deepEqual(itemSpans(libraryRows({ total: 9, columns: 3, collapsed: none }), [0, 1, 2]), [{ first: 0, last: 8 }]);
});
