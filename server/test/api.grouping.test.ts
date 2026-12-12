import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { PostIds } from '../../shared/types.ts';
import { buildTestApp, lockLibrary, seedLibrary } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';

// Group by on the server (G1-G3): GET /api/posts/ids answers in grouped order, with the groups.

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };
const at = (iso: string) => Date.parse(iso) / 1000;

/**
 * The six-post seed (P1..P6, saved in that order), on a clock at Thursday 29 October 2026, noon UTC, with real dates:
 * P1 is saved at 22:30 UTC on New Year's Eve 2025 (already 2026 in Riyadh), P5 at 23:30 UTC on 24 October 2026 (the
 * 25th in London's summer time). P3 and P6 are not synced yet (no posting date). P2 and P5 are downloaded; P5 is also
 * removed. As the seed has it: P4 watched, P6 with no account, chef_ali owns P2 and P5.
 */
async function setup(t: TestContext) {
  const ctx = await buildTestApp({ clock: createFakeClock(Date.parse('2026-10-29T12:00:00Z')) });
  t.after(() => ctx.app.close());
  const ids = seedLibrary(ctx.db);
  const dates: [number, string, string | null][] = [
    [ids.p1, '2025-12-31T22:30:00Z', '2025-06-01T00:00:00Z'],
    [ids.p2, '2026-01-01T10:00:00Z', '2025-06-20T00:00:00Z'],
    [ids.p3, '2026-02-15T10:00:00Z', null],
    [ids.p4, '2026-02-16T10:00:00Z', '2026-01-05T00:00:00Z'],
    [ids.p5, '2026-10-24T23:30:00Z', '2026-01-10T00:00:00Z'],
    [ids.p6, '2026-10-29T10:00:00Z', null],
  ];
  const update = ctx.db.prepare('UPDATE posts SET saved_at = ?, taken_at = ? WHERE id = ?');
  for (const [id, saved, taken] of dates) update.run(at(saved), taken === null ? null : at(taken), id);
  ctx.db.prepare("UPDATE posts SET download_state = 'done' WHERE id IN (?, ?)").run(ids.p2, ids.p5);
  return { ...ctx, ids };
}

const get = (app: FastifyInstance, url: string, headers: Record<string, string> = {}) =>
  app.inject({ url, headers: { ...HOST, ...headers } });
const snapshot = async (app: FastifyInstance, query: string) => (await get(app, `/api/posts/ids?${query}`)).json() as PostIds;
/** The groups as [key, label, count, start] tuples. */
const brief = (answer: PostIds) => answer.groups?.map((g) => [g.key, g.label, g.count, g.start]);

test('every grouping answers its ids in group order and its groups', async (t) => {
  const { app, ids } = await setup(t);
  const { p1, p2, p3, p4, p5, p6 } = ids;
  const cases: [string, number[], (string | number)[][]][] = [
    ['group=saved_day', [p6, p5, p4, p3, p2, p1], [
      ['2026-10-29', 'Today', 1, 0],
      ['2026-10-24', 'Sat 24 Oct', 1, 1],
      ['2026-02-16', 'Mon 16 Feb', 1, 2],
      ['2026-02-15', 'Sun 15 Feb', 1, 3],
      ['2026-01-01', 'Thu 1 Jan', 1, 4],
      ['2025-12-31', 'Wed 31 Dec 2025', 1, 5],
    ]],
    ['group=saved_week', [p6, p5, p4, p3, p2, p1], [
      ['2026-10-26', 'This week', 1, 0],
      ['2026-10-19', 'Last week', 1, 1],
      ['2026-02-16', 'Week of 16 Feb 2026', 1, 2],
      ['2026-02-09', 'Week of 9 Feb 2026', 1, 3],
      ['2025-12-29', 'Week of 29 Dec 2025', 2, 4],
    ]],
    ['group=saved_month', [p6, p5, p4, p3, p2, p1], [
      ['2026-10', 'October 2026', 2, 0],
      ['2026-02', 'February 2026', 2, 2],
      ['2026-01', 'January 2026', 1, 4],
      ['2025-12', 'December 2025', 1, 5],
    ]],
    ['group=saved_year', [p6, p5, p4, p3, p2, p1], [['2026', '2026', 5, 0], ['2025', '2025', 1, 5]]],
    ['group=posted_month', [p5, p4, p2, p1, p6, p3], [
      ['2026-01', 'January 2026', 2, 0],
      ['2025-06', 'June 2025', 2, 2],
      ['', 'Not synced yet', 2, 4],
    ]],
    ['group=posted_year', [p5, p4, p2, p1, p6, p3], [['2026', '2026', 2, 0], ['2025', '2025', 2, 2], ['', 'Not synced yet', 2, 4]]],
    ['group=account', [p4, p1, p5, p2, p3, p6], [
      ['aya.reads', '@aya.reads', 1, 0],
      ['cairo_archive_demo', '@cairo_archive_demo', 1, 1],
      ['chef_ali', '@chef_ali', 2, 2],
      ['seademo', '@seademo', 1, 4],
      ['', 'Unknown account', 1, 5],
    ]],
    ['group=type', [p5, p4, p1, p6, p2, p3], [['reel', 'Reels', 3, 0], ['post', 'Posts', 2, 3], ['tv', 'IGTV', 1, 5]]],
    ['group=watched', [p6, p5, p3, p2, p1, p4], [['unwatched', 'Unwatched', 5, 0], ['watched', 'Watched', 1, 5]]],
    // P5 is removed and downloaded: removed wins.
    ['group=status', [p5, p2, p6, p4, p3, p1], [
      ['removed', 'Removed from Instagram', 1, 0],
      ['downloaded', 'Downloaded', 1, 1],
      ['not_downloaded', 'Not downloaded', 4, 2],
    ]],
  ];
  for (const [query, order, groups] of cases) {
    const res = await get(app, `/api/posts/ids?view=all&${query}`);
    assert.equal(res.statusCode, 200, query);
    const answer = res.json() as PostIds;
    assert.deepEqual(answer.ids, order, query);
    assert.deepEqual(brief(answer), groups, query);
  }
});

test('the sort runs inside each group, and date groups follow its direction', async (t) => {
  const { app, ids } = await setup(t);
  const { p1, p2, p3, p4, p5, p6 } = ids;
  const oldest = await snapshot(app, 'view=all&group=saved_month&sort=saved_asc');
  assert.deepEqual(oldest.ids, [p1, p2, p3, p4, p5, p6]);
  assert.deepEqual(brief(oldest)?.map(([key]) => key), ['2025-12', '2026-01', '2026-02', '2026-10']);
  // Account A-Z: newest year first, accounts A-Z inside it (chef_ali's posts newest first).
  const byAccount = await snapshot(app, 'view=all&group=saved_year&sort=owner_asc');
  assert.deepEqual(byAccount.ids, [p4, p5, p2, p3, p6, p1]);
  assert.deepEqual(brief(byAccount), [['2026', '2026', 5, 0], ['2025', '2025', 1, 5]]);
  // Oldest saved inside each type.
  assert.deepEqual((await snapshot(app, 'view=all&group=type&sort=saved_asc')).ids, [p1, p4, p5, p2, p6, p3]);
  // Posts not synced yet stay last when the sort is reversed.
  const posted = await snapshot(app, 'view=all&group=posted_year&sort=saved_asc');
  assert.deepEqual(posted.ids, [p1, p2, p4, p5, p3, p6]);
  assert.deepEqual(brief(posted)?.map(([key]) => key), ['2025', '2026', '']);
});

test('dates are read in the time zone the browser sends; a missing or invalid one is UTC', async (t) => {
  const { app, ids } = await setup(t);
  const riyadh = await snapshot(app, `view=all&group=saved_month&tz=${encodeURIComponent('Asia/Riyadh')}`);
  assert.deepEqual(brief(riyadh)?.slice(2), [['2026-01', 'January 2026', 2, 4]], 'P1 is already January there');
  const london = await snapshot(app, `view=all&group=saved_day&tz=${encodeURIComponent('Europe/London')}`);
  assert.deepEqual(london.groups?.[1], { key: '2026-10-25', label: 'Sun 25 Oct', count: 1, start: 1 });
  const utc = await snapshot(app, 'view=all&group=saved_day');
  for (const tz of ['Not%2FAZone', '', 'UTC', `${'x'.repeat(200)}`])
    assert.deepEqual(await snapshot(app, `view=all&group=saved_day&tz=${tz}`), utc, tz);
  assert.equal(utc.ids.length, Object.keys(ids).filter((k) => k.startsWith('p')).length);
});

test('without a grouping, or with none or an unknown one, the answer is exactly as before: ids only', async (t) => {
  const { app } = await setup(t);
  const plain = await get(app, '/api/posts/ids?view=all');
  assert.deepEqual(Object.keys(plain.json()), ['ids']);
  for (const query of ['view=all&group=none', 'view=all&group=bogus', 'view=all&group=__proto__', 'view=all&tz=Asia%2FRiyadh'])
    assert.equal((await get(app, `/api/posts/ids?${query}`)).body, plain.body, query);
});

test('filters and search keep working with a grouping, and its groups cover only the posts they match', async (t) => {
  const { app, ids } = await setup(t);
  const { p1, p2, p3, p6 } = ids;
  // The default view (unwatched) leaves out P4 (watched) and P5 (removed from Instagram).
  const unwatched = await snapshot(app, 'group=type');
  assert.deepEqual(unwatched.ids, [p1, p6, p2, p3]);
  assert.deepEqual(brief(unwatched), [['reel', 'Reels', 1, 0], ['post', 'Posts', 2, 1], ['tv', 'IGTV', 1, 3]]);
  const search = await snapshot(app, `view=all&group=account&q=${encodeURIComponent('طبخ')}`);
  assert.deepEqual(search.ids, [p2]);
  assert.deepEqual(brief(search), [['chef_ali', '@chef_ali', 1, 0]]);
  assert.deepEqual(await snapshot(app, 'view=all&group=account&q=nothing-matches-this'), { ids: [], groups: [] });
});

test('triage resumes in the grouped order, and a select-all over a grouped query still acts on every post', async (t) => {
  const { app, db, ids } = await setup(t);
  const put = await app.inject({
    method: 'PUT',
    url: '/api/triage/position',
    headers: WRITE,
    payload: { query: 'view=all&group=type', postId: ids.p6 },
  });
  assert.equal(put.statusCode, 204);
  // Reels (P5, P4, P1) come first, so P6 is fourth; ungrouped it would be first, and so not offered at all.
  const resume = (await get(app, '/api/triage/position?view=all&group=type')).json() as { postId: number; index: number };
  assert.deepEqual([resume.postId, resume.index], [ids.p6, 3]);
  // Another grouping is another filter, with a position of its own.
  assert.equal((await get(app, '/api/triage/position?view=all&group=account')).body, 'null');

  const bulk = await app.inject({
    method: 'POST',
    url: '/api/bulk',
    headers: WRITE,
    payload: { selector: { query: { view: 'all', group: 'saved_day' }, excludeIds: [] }, action: { type: 'watched', value: true } },
  });
  assert.equal(bulk.statusCode, 200, bulk.body);
  const { n } = db.prepare('SELECT count(*) AS n FROM posts WHERE watched_at IS NULL').get() as { n: number };
  assert.equal(n, 0);
  const bad = await app.inject({
    method: 'POST',
    url: '/api/bulk',
    headers: WRITE,
    payload: { selector: { query: { group: 'bogus' }, excludeIds: [] }, action: { type: 'watched', value: true } },
  });
  assert.equal(bad.statusCode, 400);
});

test('a grouped list is behind the password lock like any other', async (t) => {
  const { app, db } = await setup(t);
  const { cookie } = await lockLibrary(db, Date.parse('2026-10-29T12:00:00Z'));
  const locked = await get(app, '/api/posts/ids?group=saved_day&tz=Europe%2FLondon');
  assert.equal(locked.statusCode, 401);
  assert.deepEqual(locked.json(), { error: 'The dashboard is locked.', code: 'LOCKED' });
  const open = await get(app, '/api/posts/ids?group=saved_day&tz=Europe%2FLondon', { cookie });
  assert.equal(open.statusCode, 200);
  assert.ok((open.json() as PostIds).groups?.length);
});

test('grouped by watched, triage goes on after a post that has since been watched', async (t) => {
  const { app, db, ids } = await setup(t);
  const put = await app.inject({
    method: 'PUT',
    url: '/api/triage/position',
    headers: WRITE,
    payload: { query: 'view=unwatched&group=watched', postId: ids.p3 },
  });
  assert.equal(put.statusCode, 204);
  db.prepare('UPDATE posts SET watched_at = 1 WHERE id = ?').run(ids.p3);
  // Unwatched (P5 is removed, so not in it), newest saved first: P6, P2, P1. P3 sat between P6 and P2, so triage goes on
  // from P2.
  const resume = (await get(app, '/api/triage/position?view=unwatched&group=watched')).json() as { postId: number; index: number };
  assert.deepEqual([resume.postId, resume.index], [ids.p2, 1]);
});
