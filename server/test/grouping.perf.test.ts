import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { Database } from 'node:sqlite';
import { GROUPINGS } from '../../shared/query.ts';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import type { LibraryQuery } from '../../shared/types.ts';
import { listIdsQuery, selectListIds, selectPostIds } from '../src/library/query.ts';
import { createTestDb, seedBulk } from './helpers.ts';

// A grouped list of the user's library size stays fast: one SQL read, keys in one pass (G3).

const POSTS = 72_415;
/** The ungrouped snapshot's budget (query.perf.test.ts) plus as much again for the grouping. */
const BUDGET_MS = 200;
const OPTIONS = { timeZone: 'Europe/London', now: Date.parse('2026-10-29T12:00:00Z') };

let db: Database;
before(() => {
  db = createTestDb();
  seedBulk(db, POSTS);
  // Saves spread over ten years (so thousands of days, summer times included), posting dates before them, every
  // seventh not synced yet, and a tenth of the posts downloaded.
  db.exec(`UPDATE posts SET saved_at = 1477000000 + id * 4357,
    taken_at = CASE WHEN id % 7 = 0 THEN NULL ELSE 1477000000 + id * 4357 - (id % 400) * 86400 END,
    download_state = CASE WHEN id % 10 = 3 THEN 'done' ELSE 'none' END`);
});

/** Fastest of three runs after a priming call, so one scheduling hiccup cannot fail the test. */
function warmMillis(fn: () => void): number {
  fn();
  const runs: number[] = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    fn();
    runs.push(performance.now() - start);
  }
  return Math.min(...runs);
}

/** How SQLite reads a grouped list: which index, and whether it sorts. */
function planOf(q: LibraryQuery): string {
  const { sql, params } = listIdsQuery(q, [], q.group);
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => row.detail)
    .join(' | ');
}

test(`every grouping of ${POSTS.toLocaleString('en-GB')} posts answers within ${BUDGET_MS} ms`, (t) => {
  const all = { ...DEFAULT_QUERY, view: 'all' as const };
  const plain = selectPostIds(db, all);
  assert.equal(plain.length, POSTS);
  const times: string[] = [];
  for (const group of GROUPINGS.filter((g) => g !== 'none')) {
    const q = { ...all, group };
    const answer = selectListIds(db, q, OPTIONS);
    assert.equal(answer.ids.length, POSTS, group);
    assert.deepEqual([...answer.ids].sort((a, b) => a - b), [...plain].sort((a, b) => a - b), group);
    assert.equal(answer.groups?.reduce((n, g) => n + g.count, 0), POSTS, group);
    // Small seeded rows hide what reading each post's row costs on a real library; the plan shows it.
    assert.match(planOf(q), /SCAN posts USING COVERING INDEX posts_(list|saved_at)/, group);
    assert.match(planOf({ ...DEFAULT_QUERY, group }), /SCAN posts USING COVERING INDEX posts_list/, `${group}, unwatched`);
    const ms = warmMillis(() => JSON.stringify(selectListIds(db, q, OPTIONS)));
    times.push(`${group} ${ms.toFixed(1)} ms (${answer.groups?.length} groups)`);
    assert.ok(ms < BUDGET_MS, `${group} took ${ms.toFixed(1)} ms`);
  }
  t.diagnostic(times.join(', '));
});
