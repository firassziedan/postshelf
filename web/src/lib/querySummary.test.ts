import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { Folder, Label } from '../../../shared/types.ts';
import { querySummary } from './querySummary.ts';

const folders: Folder[] = [
  { id: 3, name: 'Watch later', emoji: null, position: 0 },
  { id: 4, name: 'طبخ', emoji: '🍳', position: 1 },
];
const labels: Label[] = [
  { id: 1, name: 'Recipes', color: '#ef4444' },
  { id: 2, name: 'سفر', color: '#3b82f6' },
];

test('the default library reads "Unwatched · newest saved first"', () => {
  assert.deepEqual(querySummary(DEFAULT_QUERY, { folders, labels }), ['Unwatched', 'newest saved first']);
});

test('every view and sort has its words', () => {
  const view = (v: typeof DEFAULT_QUERY.view) => querySummary({ ...DEFAULT_QUERY, view: v }, {})[0];
  assert.deepEqual(
    (['unwatched', 'watched', 'all', 'downloaded', 'removed'] as const).map(view),
    ['Unwatched', 'Watched', 'All posts', 'Downloaded', 'Removed from Instagram'],
  );
  const sort = (s: typeof DEFAULT_QUERY.sort) => querySummary({ ...DEFAULT_QUERY, sort: s }, {}).at(-1);
  assert.deepEqual(
    (['saved_desc', 'saved_asc', 'owner_asc'] as const).map(sort),
    ['newest saved first', 'oldest saved first', 'accounts A–Z'],
  );
});

test('each filter in effect is named, between the view and the sort, one part each (each part is laid out on its own)', () => {
  const parts = querySummary(
    { ...DEFAULT_QUERY, view: 'all', folderId: 4, labelIds: [2, 1], kinds: ['reel', 'tv'], q: 'pasta', isPrivate: true, sort: 'saved_asc' },
    { folders, labels },
  );
  assert.deepEqual(parts, ['All posts', '🍳 طبخ', 'سفر', 'Recipes', 'Reels and IGTV', 'search “pasta”', 'private accounts only', 'oldest saved first']);
  assert.deepEqual(querySummary({ ...DEFAULT_QUERY, folderId: 3, isPrivate: false }, { folders }), [
    'Unwatched',
    '📁 Watch later',
    'public accounts only',
    'newest saved first',
  ]);
});

test('a folder or label that has not loaded (or was deleted) still says what kind of filter it is', () => {
  assert.deepEqual(querySummary({ ...DEFAULT_QUERY, folderId: 9, labelIds: [8] }, {}), ['Unwatched', '📁 a folder', 'a label', 'newest saved first']);
});

test('a saved-date range is named with its days', () => {
  const day = (y: number, m: number, d: number) => Math.floor(new Date(y, m - 1, d).getTime() / 1000);
  const name = (seconds: number) => new Date(seconds * 1000).toLocaleDateString();
  const from = day(2026, 1, 5);
  const to = day(2026, 2, 1) + 86_399;
  assert.equal(querySummary({ ...DEFAULT_QUERY, savedFrom: from, savedTo: to }, {})[1], `saved ${name(from)} – ${name(to)}`);
  assert.equal(querySummary({ ...DEFAULT_QUERY, savedFrom: from }, {})[1], `saved since ${name(from)}`);
  assert.equal(querySummary({ ...DEFAULT_QUERY, savedTo: to }, {})[1], `saved until ${name(to)}`);
});
