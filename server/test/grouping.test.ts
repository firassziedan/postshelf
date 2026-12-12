import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LibrarySort, PostGroup } from '../../shared/types.ts';
import { groupRows, resolveTimeZone } from '../src/library/grouping.ts';
import type { GroupedBy, GroupRow } from '../src/library/grouping.ts';

// The grouping of a list (G1-G3), as pure functions over the rows the ids query reads, in the list's sort order.

/** Unix seconds of an ISO time. */
const at = (iso: string) => Date.parse(iso) / 1000;
/** Thursday 29 October 2026, noon UTC. */
const NOW = Date.parse('2026-10-29T12:00:00Z');

/** Rows with ids 1, 2, 3... in the order given. */
const rows = (...values: GroupRow['value'][]): GroupRow[] => values.map((value, i) => ({ id: i + 1, value }));

function grouped(
  list: GroupRow[],
  group: GroupedBy,
  { sort = 'saved_desc', timeZone = 'UTC', now = NOW }: { sort?: LibrarySort; timeZone?: string; now?: number } = {},
) {
  return groupRows(list, group, sort, { timeZone, now });
}

/** The groups as [key, label, count, start] tuples, to read them at a glance. */
const brief = (groups: PostGroup[]) => groups.map((g) => [g.key, g.label, g.count, g.start]);

test('days: Today and Yesterday, then the weekday and date, with the year when it is not this year', () => {
  const list = rows(
    at('2026-10-29T08:00:00Z'),
    at('2026-10-29T00:00:00Z'),
    at('2026-10-28T23:59:59Z'),
    at('2026-10-27T10:00:00Z'),
    at('2026-01-01T00:00:00Z'),
    at('2025-12-31T23:00:00Z'),
  );
  const { ids, groups } = grouped(list, 'saved_day');
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(brief(groups), [
    ['2026-10-29', 'Today', 2, 0],
    ['2026-10-28', 'Yesterday', 1, 2],
    ['2026-10-27', 'Tue 27 Oct', 1, 3],
    ['2026-01-01', 'Thu 1 Jan', 1, 4],
    ['2025-12-31', 'Wed 31 Dec 2025', 1, 5],
  ]);
});

test('Yesterday and the year are read on the clock: across New Year, the 30th of December is last year', () => {
  const list = rows(at('2027-01-01T01:00:00Z'), at('2026-12-31T12:00:00Z'), at('2026-12-30T12:00:00Z'));
  const now = Date.parse('2027-01-01T12:00:00Z');
  assert.deepEqual(brief(grouped(list, 'saved_day', { now }).groups), [
    ['2027-01-01', 'Today', 1, 0],
    ['2026-12-31', 'Yesterday', 1, 1],
    ['2026-12-30', 'Wed 30 Dec 2026', 1, 2],
  ]);
  // Monday 28 December starts the week of 1 January 2027.
  assert.deepEqual(brief(grouped(list, 'saved_week', { now }).groups), [['2026-12-28', 'This week', 3, 0]]);
});

test('weeks start on Monday: This week, Last week, then the week of its Monday', () => {
  const list = rows(
    at('2026-10-29T08:00:00Z'), // Thursday
    at('2026-10-26T00:00:00Z'), // Monday, this week
    at('2026-10-25T23:59:59Z'), // Sunday, last week
    at('2026-10-19T00:00:00Z'), // Monday, last week
    at('2026-10-18T12:00:00Z'), // Sunday, the week before
    at('2026-01-01T12:00:00Z'), // a Thursday: its week starts in 2025
  );
  assert.deepEqual(brief(grouped(list, 'saved_week').groups), [
    ['2026-10-26', 'This week', 2, 0],
    ['2026-10-19', 'Last week', 2, 2],
    ['2026-10-12', 'Week of 12 Oct 2026', 1, 4],
    ['2025-12-29', 'Week of 29 Dec 2025', 1, 5],
  ]);
});

test('months and years', () => {
  const list = rows(at('2026-10-29T08:00:00Z'), at('2026-10-01T00:00:00Z'), at('2026-09-30T23:59:59Z'), at('2025-12-31T00:00:00Z'));
  assert.deepEqual(brief(grouped(list, 'saved_month').groups), [
    ['2026-10', 'October 2026', 2, 0],
    ['2026-09', 'September 2026', 1, 2],
    ['2025-12', 'December 2025', 1, 3],
  ]);
  assert.deepEqual(brief(grouped(list, 'saved_year').groups), [
    ['2026', '2026', 3, 0],
    ['2025', '2025', 1, 3],
  ]);
});

test('date groups follow the sort: oldest first for Oldest saved, newest first for Account A-Z, the sort kept inside', () => {
  const day = (d: number, h = 12) => at(`2026-10-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`);
  // Oldest saved: the rows come oldest first.
  const ascending = grouped(rows(day(20), day(27, 8), day(27, 20), day(29)), 'saved_day', { sort: 'saved_asc' });
  assert.deepEqual(ascending.ids, [1, 2, 3, 4]);
  assert.deepEqual(brief(ascending.groups), [
    ['2026-10-20', 'Tue 20 Oct', 1, 0],
    ['2026-10-27', 'Tue 27 Oct', 2, 1],
    ['2026-10-29', 'Today', 1, 3],
  ]);
  // Account A-Z: the rows come in account order, whatever their dates; inside each day that order stays.
  const byAccount = grouped(rows(day(27), day(29, 9), day(20), day(27, 3), day(29, 20)), 'saved_day', { sort: 'owner_asc' });
  assert.deepEqual(byAccount.ids, [2, 5, 1, 4, 3]);
  assert.deepEqual(brief(byAccount.groups), [
    ['2026-10-29', 'Today', 2, 0],
    ['2026-10-27', 'Tue 27 Oct', 2, 2],
    ['2026-10-20', 'Tue 20 Oct', 1, 4],
  ]);
});

test('posting dates: posts not synced yet form the last group, whichever way the sort goes', () => {
  const list = rows(null, at('2024-03-02T00:00:00Z'), at('2026-10-01T00:00:00Z'), null, at('2024-03-31T00:00:00Z'));
  const newest = grouped(list, 'posted_month');
  assert.deepEqual(newest.ids, [3, 2, 5, 1, 4]);
  assert.deepEqual(brief(newest.groups), [
    ['2026-10', 'October 2026', 1, 0],
    ['2024-03', 'March 2024', 2, 1],
    ['', 'Not synced yet', 2, 3],
  ]);
  const oldest = grouped(list, 'posted_year', { sort: 'saved_asc' });
  assert.deepEqual(oldest.ids, [2, 5, 3, 1, 4]);
  assert.deepEqual(brief(oldest.groups), [
    ['2024', '2024', 2, 0],
    ['2026', '2026', 1, 2],
    ['', 'Not synced yet', 2, 3],
  ]);
});

test('accounts: A-Z ignoring case, whatever the sort, and posts with no account last', () => {
  const list = rows('zed', null, 'alice', 'Bob', 'Alice', '', 'bob');
  for (const sort of ['saved_desc', 'saved_asc', 'owner_asc'] as const) {
    const { ids, groups } = grouped(list, 'account', { sort });
    assert.deepEqual(ids, [3, 5, 4, 7, 1, 2, 6], sort);
    assert.deepEqual(brief(groups), [
      ['alice', '@alice', 2, 0],
      ['bob', '@Bob', 2, 2],
      ['zed', '@zed', 1, 4],
      ['', 'Unknown account', 2, 5],
    ], sort);
  }
});

test('types, watched and status come in their fixed order, and only groups with posts are listed', () => {
  assert.deepEqual(brief(grouped(rows('tv', 'reel', 'post', 'reel'), 'type').groups), [
    ['reel', 'Reels', 2, 0],
    ['post', 'Posts', 1, 2],
    ['tv', 'IGTV', 1, 3],
  ]);
  const noPosts = grouped(rows('tv', 'reel'), 'type', { sort: 'saved_asc' });
  assert.deepEqual(noPosts.ids, [2, 1]);
  assert.deepEqual(brief(noPosts.groups), [['reel', 'Reels', 1, 0], ['tv', 'IGTV', 1, 1]]);

  const watched = grouped(rows(1, 0, 1, 0), 'watched');
  assert.deepEqual(watched.ids, [2, 4, 1, 3]);
  assert.deepEqual(brief(watched.groups), [['unwatched', 'Unwatched', 2, 0], ['watched', 'Watched', 2, 2]]);

  const status = grouped(rows('not_downloaded', 'removed', 'downloaded', 'removed'), 'status');
  assert.deepEqual(status.ids, [2, 4, 3, 1]);
  assert.deepEqual(brief(status.groups), [
    ['removed', 'Removed from Instagram', 2, 0],
    ['downloaded', 'Downloaded', 1, 2],
    ['not_downloaded', 'Not downloaded', 1, 3],
  ]);
});

test('an empty list has no groups', () => {
  for (const group of ['saved_day', 'account', 'status'] as const) assert.deepEqual(grouped([], group), { ids: [], groups: [] });
});

test('days are the time zone’s own: the same moment is Today in Riyadh and Yesterday in UTC', () => {
  const now = Date.parse('2026-10-29T22:30:00Z'); // 01:30 on the 30th in Riyadh (UTC+3)
  const list = rows(at('2026-10-29T21:30:00Z'), at('2026-10-29T20:00:00Z'));
  assert.deepEqual(brief(grouped(list, 'saved_day', { now }).groups), [['2026-10-29', 'Today', 2, 0]]);
  assert.deepEqual(brief(grouped(list, 'saved_day', { now, timeZone: 'Asia/Riyadh' }).groups), [
    ['2026-10-30', 'Today', 1, 0],
    ['2026-10-29', 'Yesterday', 1, 1],
  ]);
  // Months and years too: New Year's Eve at 22:30 UTC is already January in Riyadh.
  const eve = rows(at('2025-12-31T22:30:00Z'));
  assert.deepEqual(brief(grouped(eve, 'saved_month', { timeZone: 'Asia/Riyadh' }).groups), [['2026-01', 'January 2026', 1, 0]]);
  assert.deepEqual(brief(grouped(eve, 'saved_year').groups), [['2025', '2025', 1, 0]]);
});

test('a change of clocks moves days at the right moment (London leaves summer time at 01:00 UTC on 25 October 2026)', () => {
  const list = rows(
    at('2026-10-26T00:30:00Z'), // 00:30 GMT on the 26th
    at('2026-10-25T23:30:00Z'), // 23:30 GMT on the 25th: an hour later in summer time would be the 26th
    at('2026-10-25T00:30:00Z'), // 01:30 BST on the 25th
    at('2026-10-24T23:30:00Z'), // 00:30 BST on the 25th
    at('2026-10-24T22:30:00Z'), // 23:30 BST on the 24th
  );
  assert.deepEqual(brief(grouped(list, 'saved_day', { timeZone: 'Europe/London' }).groups), [
    ['2026-10-26', 'Mon 26 Oct', 1, 0],
    ['2026-10-25', 'Sun 25 Oct', 3, 1],
    ['2026-10-24', 'Sat 24 Oct', 1, 4],
  ]);
  assert.deepEqual(brief(grouped(list, 'saved_day').groups), [
    ['2026-10-26', 'Mon 26 Oct', 1, 0],
    ['2026-10-25', 'Sun 25 Oct', 2, 1],
    ['2026-10-24', 'Sat 24 Oct', 2, 3],
  ]);
  // New York springs forward at 07:00 UTC on 8 March 2026: 04:30 UTC is still the 7th there, 23:30 UTC the 8th.
  const spring = rows(at('2026-03-09T03:30:00Z'), at('2026-03-08T23:30:00Z'), at('2026-03-08T04:30:00Z'));
  assert.deepEqual(brief(grouped(spring, 'saved_day', { timeZone: 'America/New_York' }).groups), [
    ['2026-03-08', 'Sun 8 Mar', 2, 0],
    ['2026-03-07', 'Sat 7 Mar', 1, 2],
  ]);
});

test('a time zone that is missing, invalid or too long reads as UTC', () => {
  assert.equal(resolveTimeZone('Asia/Riyadh'), 'Asia/Riyadh');
  assert.equal(resolveTimeZone('Europe/London'), 'Europe/London');
  for (const odd of [null, undefined, '', 'Not/AZone', 'UTC+99', `Europe/${'x'.repeat(80)}`, 42])
    assert.equal(resolveTimeZone(odd), 'UTC', String(odd));
  const list = rows(at('2026-10-24T23:30:00Z'));
  assert.deepEqual(grouped(list, 'saved_day', { timeZone: 'Not/AZone' }), grouped(list, 'saved_day'));
});

test('an unknown grouping is refused, own keys only', () => {
  for (const odd of ['none', 'bogus', '__proto__', 'toString'])
    assert.throws(() => grouped(rows(1), odd as GroupedBy), { name: 'ValidationError' }, odd);
});
