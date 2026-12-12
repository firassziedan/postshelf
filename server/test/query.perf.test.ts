import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { Database } from 'node:sqlite';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { cardsByIds, listIdsQuery, listPosts, selectPostIds } from '../src/library/query.ts';
import { createTestDb, seedBulk } from './helpers.ts';

const POSTS = 72_000;
const PAGE = 200;
/** The default view (unwatched): all but the watched tenth and the removed fiftieth, which seedBulk keeps apart. */
const UNWATCHED = POSTS - POSTS / 10 - POSTS / 50;
const BUDGET_MS = 50;
/** The whole list's ids at once, fetched once per query change. */
const SNAPSHOT_BUDGET_MS = 100;

let db: Database;
before(() => {
  db = createTestDb();
  seedBulk(db, POSTS); // 10% watched, 2% removed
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

test('default view stays fast on a 72,000-post library', () => {
  const first = listPosts(db, DEFAULT_QUERY, 0, PAGE);
  assert.equal(first.total, UNWATCHED);
  assert.equal(first.items.length, PAGE);
  // the newest post is watched, so the one before it leads
  assert.equal(first.items[0].savedAt, (POSTS - 1) * 10);
  const ms = warmMillis(() => listPosts(db, DEFAULT_QUERY, 0, PAGE));
  assert.ok(ms < BUDGET_MS, `page 0 took ${ms.toFixed(1)} ms`);
});

test('a deep page stays fast too', () => {
  const deep = listPosts(db, DEFAULT_QUERY, 60_000, PAGE);
  assert.equal(deep.items.length, PAGE);
  const saved = deep.items.map((c) => c.savedAt);
  assert.deepEqual(saved, [...saved].sort((a, b) => b - a)); // still newest first
  assert.ok(deep.items.every((c) => !c.watched));
  const ms = warmMillis(() => listPosts(db, DEFAULT_QUERY, 60_000, PAGE));
  assert.ok(ms < BUDGET_MS, `OFFSET 60000 took ${ms.toFixed(1)} ms`);
});

test('the id snapshot of the default view, and the cards of a deep slice of it, stay fast', () => {
  const ids = selectPostIds(db, DEFAULT_QUERY);
  assert.equal(ids.length, UNWATCHED);
  assert.deepEqual(ids.slice(0, PAGE), listPosts(db, DEFAULT_QUERY, 0, PAGE).items.map((c) => c.id));
  const ms = warmMillis(() => JSON.stringify({ ids: selectPostIds(db, DEFAULT_QUERY) }));
  assert.ok(ms < SNAPSHOT_BUDGET_MS, `the ids of ${ids.length} posts took ${ms.toFixed(1)} ms`);

  const deep = ids.slice(60_000, 60_000 + PAGE);
  assert.deepEqual(cardsByIds(db, deep).map((c) => c.id), deep);
  const cardsMs = warmMillis(() => cardsByIds(db, deep));
  assert.ok(cardsMs < BUDGET_MS, `${PAGE} cards by id took ${cardsMs.toFixed(1)} ms`);
});

test('on 72,000 posts the id snapshots read only the covering index, so real (fat) rows cannot slow them', () => {
  // The seeded rows are small and in memory, so timing alone would pass even if a snapshot read every post's row: a
  // real library's rows carry kilobytes of export and media data each. The plan is what guards that cost.
  const lists = [{}, { kinds: ['reel' as const] }, { isPrivate: true }, { q: 'the' }, { q: 'the cooking' }, { q: 'a' }];
  for (const list of lists) {
    const { sql, params } = listIdsQuery({ ...DEFAULT_QUERY, ...list });
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...params)
      .map((row) => row.detail)
      .join(' | ');
    assert.match(plan, /SCAN posts USING COVERING INDEX posts_list/, JSON.stringify(list));
    assert.doesNotMatch(plan, /TEMP B-TREE/, JSON.stringify(list));
  }
});
