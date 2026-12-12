import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PostGroup } from '../../../shared/types.ts';
import { libraryRows } from './groupRows.ts';
import { rangeIds, shownIndexesBetween } from './rowRange.ts';

// A shift-click in the list ticks the posts between the last box ticked and this one: the posts on the rows shown.

const groups: PostGroup[] = [
  { key: '2026-10', label: 'October 2026', count: 3, start: 0 },
  { key: '2026-09', label: 'September 2026', count: 4, start: 3 },
  { key: '2026-08', label: 'August 2026', count: 3, start: 7 },
];
const none = new Set<string>();
// The list's snapshot: item index i is post 100 + i.
const ids = Array.from({ length: 10 }, (_, i) => 100 + i);

test('a range covers both ends and everything between, whichever end was clicked first', () => {
  const rows = libraryRows({ total: 10, columns: 1, collapsed: none });
  assert.deepEqual(shownIndexesBetween(rows, 2, 5), [2, 3, 4, 5]);
  assert.deepEqual(shownIndexesBetween(rows, 5, 2), [2, 3, 4, 5]);
  assert.deepEqual(shownIndexesBetween(rows, 4, 4), [4]);
  assert.deepEqual(rangeIds(rows, ids, 8, 6), [106, 107, 108]);
});

test('a range across group headers takes the posts of every open group in between', () => {
  const rows = libraryRows({ total: 10, columns: 1, groups, collapsed: none });
  assert.deepEqual(shownIndexesBetween(rows, 1, 8), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('the posts of a collapsed group in between are left out: they are not on screen', () => {
  const rows = libraryRows({ total: 10, columns: 1, groups, collapsed: new Set(['2026-09']) });
  assert.deepEqual(shownIndexesBetween(rows, 1, 8), [1, 2, 7, 8]);
  assert.deepEqual(rangeIds(rows, ids, 8, 1), [101, 102, 107, 108]);
});

test('posts whose window has not loaded are in the range, by their ids in the snapshot', () => {
  const big = Array.from({ length: 1000 }, (_, i) => i * 3);
  const rows = libraryRows({ total: 1000, columns: 1, collapsed: none });
  const range = rangeIds(rows, big, 10, 890);
  assert.equal(range.length, 881);
  assert.equal(range[0], 30);
  assert.equal(range.at(-1), 2670);
});

test('an index past the end of a snapshot that is shorter than the rows adds no id', () => {
  const rows = libraryRows({ total: 10, columns: 1, collapsed: none });
  assert.deepEqual(rangeIds(rows, ids.slice(0, 5), 3, 7), [103, 104]);
});
