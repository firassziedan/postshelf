import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateInputValue, endOfDay, savedDateLabel, startOfDay, timeAgo } from './dates.ts';

// Built from local calendar parts, so the expectations hold in whatever time zone the tests run in.
const localSeconds = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
  Math.floor(new Date(y, m - 1, d, h, min, s).getTime() / 1000);

test('startOfDay is local midnight in unix seconds', () => {
  assert.equal(startOfDay('2026-10-25'), localSeconds(2026, 10, 25));
});

test('endOfDay is the last second of the same local day, so the day itself is included', () => {
  assert.equal(endOfDay('2026-10-25'), localSeconds(2026, 10, 25, 23, 59, 59));
  assert.equal(endOfDay('2026-10-25'), startOfDay('2026-10-26')! - 1);
});

test('month and year ends roll over correctly', () => {
  assert.equal(endOfDay('2026-12-31'), startOfDay('2027-01-01')! - 1);
  assert.equal(endOfDay('2028-02-29'), startOfDay('2028-03-01')! - 1);
});

test('an empty or impossible date is no date', () => {
  for (const bad of ['', 'abc', '2026-13-01', '2026-02-30', '2026-1-5', '26-10-25']) {
    assert.equal(startOfDay(bad), null, bad);
    assert.equal(endOfDay(bad), null, bad);
  }
});

test('dateInputValue turns seconds back into the local calendar day, and null into empty', () => {
  assert.equal(dateInputValue(null), '');
  assert.equal(dateInputValue(localSeconds(2026, 1, 5)), '2026-01-05');
  assert.equal(dateInputValue(localSeconds(2026, 10, 25, 23, 59, 59)), '2026-10-25');
});

test('a date survives the round trip through both ends of the day', () => {
  for (const day of ['2026-03-08', '2026-11-01', '2024-02-29', '2026-10-25']) {
    assert.equal(dateInputValue(startOfDay(day)), day);
    assert.equal(dateInputValue(endOfDay(day)), day);
  }
});

test('timeAgo says how long ago a moment was, in the largest whole unit', () => {
  const now = Date.UTC(2026, 9, 26, 12);
  const ago = (ms: number) => timeAgo(now - ms, now);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  assert.equal(ago(0), 'just now');
  assert.equal(ago(59_000), 'just now');
  assert.equal(ago(-5 * MIN), 'just now', 'a clock that is a little ahead');
  assert.equal(ago(MIN), '1 minute ago');
  assert.equal(ago(42 * MIN), '42 minutes ago');
  assert.equal(ago(HOUR), '1 hour ago');
  assert.equal(ago(23 * HOUR + 59 * MIN), '23 hours ago');
  assert.equal(ago(DAY), '1 day ago');
  assert.equal(ago(2 * DAY + 3 * HOUR), '2 days ago');
  assert.equal(ago(29 * DAY), '29 days ago');
  assert.equal(ago(45 * DAY), '1 month ago');
  assert.equal(ago(200 * DAY), '6 months ago');
  assert.equal(ago(400 * DAY), '1 year ago');
  assert.equal(ago(3 * 365 * DAY), '3 years ago');
});

test('the saved date reads the same as the per-call toLocaleDateString it replaces, in the viewer\'s locale', () => {
  const options = { year: 'numeric', month: 'short', day: 'numeric' } as const;
  for (const seconds of [0, 1_700_000_000, localSeconds(2026, 2, 28, 23, 59, 59), localSeconds(2026, 3, 1)])
    assert.equal(savedDateLabel(seconds), new Date(seconds * 1000).toLocaleDateString(undefined, options), String(seconds));
  // Local days: the last second of one day and the first of the next are two dates.
  assert.notEqual(savedDateLabel(localSeconds(2026, 2, 28, 23, 59, 59)), savedDateLabel(localSeconds(2026, 3, 1)));
});
