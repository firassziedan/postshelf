import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedFeedPath } from '../src/instagram/feed.ts';
import { PACING } from '../src/instagram/limits.ts';
import { igAnswer } from './support/igAnswers.ts';
import { addPost, cursorOf, drive, harness, HOUR, NOW, passDone, STUCK, syncRow, wait } from './support/syncHarness.ts';
import type { Feed } from './support/syncHarness.ts';

// The saved-posts sync when a cursor gives out (see sync.test.ts for the harness): a restart from the top keeps the
// run's own mode (P58), and a page that says more follow without a usable next cursor is a failed attempt, never the
// end of the feed (P57). Nothing here reaches Instagram or its CDN.

const ATTEMPTS = 2 * (1 + PACING.transientRetries); // two failed attempts at a cursor, each with the pacer's retries
const repeat = (path: string, times: number) => Array<string>(times).fill(path);
/** A readable page that says more posts follow, but names no next cursor. */
const CURSORLESS = (path: string) => igAnswer(path, 200, { items: [], num_results: 0, more_available: true, status: 'ok' });

test('a stuck cursor during an incremental run restarts from the top and still ends after two empty pages, leaving full_pass_completed_at unchanged', async (t) => {
  const feed: Feed = {
    '': { codes: ['TopPost1'], next: 'c1' },
    c1: { codes: ['NextPost1'], next: 'c2' },
    c2: { codes: ['DeepPost1'], next: 'c3' },
    c3: { codes: ['LastPost1'], next: null, more: false },
  };
  const lastPass = NOW - 48 * HOUR;
  const s = await harness(t, {
    feed,
    row: { enabled: 1, mode: 'incremental', cursor: 'stuck', full_pass_completed_at: lastPass, last_run_finished_at: null },
    answer: (path) => (cursorOf(path) === 'stuck' ? STUCK(path) : undefined),
    before: (db) => ['TopPost1', 'NextPost1', 'DeepPost1', 'LastPost1'].forEach((code) => addPost(db, code)),
  });

  await drive(s.clock, () => syncRow(s.db).last_run_finished_at !== null);
  assert.deepEqual(
    s.jobs,
    [...repeat(savedFeedPath('stuck'), ATTEMPTS), savedFeedPath(null), savedFeedPath('c1')],
    'the top page and the next added nothing: the look for new saves ends there, as it would have without the stuck cursor',
  );
  const row = syncRow(s.db);
  assert.equal(row.full_pass_completed_at, lastPass, 'no full pass is recorded');
  assert.equal(row.mode, 'incremental');
  assert.equal(row.cursor, null);
  assert.equal(row.error, null);
  assert.ok(
    s.published.every((p) => p.mode === 'incremental'),
    'the run never turned into a full one',
  );
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, ATTEMPTS + 2, 'and nothing more is asked');
});

test('a page that says more follow but names no next cursor is a failed attempt, never the end of the feed (P57)', async (t) => {
  let cursorless = 0;
  const s = await harness(t, {
    feed: { '': { codes: [], next: 'c1' }, c1: { codes: [], next: null, more: false } },
    answer: (path) => (cursorOf(path) === 'c1' && cursorless++ < 2 ? CURSORLESS(path) : undefined),
  });
  s.sync.start();
  await drive(s.clock, () => s.jobs.length === 4);
  // Two such pages at c1 made it stuck: the pass started over from the top instead of ending.
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c1'), savedFeedPath(null)]);
  assert.equal(syncRow(s.db).full_pass_completed_at, null, 'the pass is not recorded as done');
  assert.equal(syncRow(s.db).cursor, 'c1', 'the stuck cursor stays stored until the top answers');
  await drive(s.clock, passDone(s.db));
  assert.deepEqual(s.jobs.slice(4), [savedFeedPath('c1')], 'only a page with more_available false ends it');
});

test('a first page that says more follow but names no next cursor stops the sync, and records nothing as done (P57)', async (t) => {
  const s = await harness(t, { feed: {}, answer: CURSORLESS });
  s.sync.start();
  await drive(s.clock, () => s.sync.status().error !== null);
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath(null)]);
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, 2, 'it does not ask again by itself');
  const row = syncRow(s.db);
  assert.equal(row.full_pass_completed_at, null);
  assert.equal(row.last_run_finished_at, null, 'the pass is still under way');
  assert.equal(row.mode, 'full');
  assert.match(s.sync.status().error ?? '', /first page/);
});

test('a numeric next_max_id is followed as the next cursor (P57)', async (t) => {
  const s = await harness(t, {
    feed: { '12345': { codes: [], next: null, more: false } },
    answer: (path) =>
      cursorOf(path) === '' ? igAnswer(path, 200, { items: [], more_available: true, next_max_id: 12345, status: 'ok' }) : undefined,
  });
  s.sync.start();
  await drive(s.clock, passDone(s.db));
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('12345')]);
});
