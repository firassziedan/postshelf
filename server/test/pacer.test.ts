import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IgUnavailableError } from '../src/instagram/errors.ts';
import { lastRequestAt, logRequest } from '../src/instagram/requestLog.ts';
import { createTestDb } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';
import { DAY, HOUR, MIN, OK, OK_DATA, SEC, SLOW_DOWN } from './support/pacerHarness.ts';
import { assertAnswered, assertRejected, bg, gaps, harness, ia, seed, track } from './support/pacerHarness.ts';

// The pacer's pacing: one request at a time, gaps, lane priority, the idle lane, budgets and 429 backoff (spec §8.3).
// Hard stops, pauses, transport failures, the log and cancelling are in pacer.stops.test.ts.

test('1 never two requests in flight: 20 mixed-lane jobs give 0 overlaps', async () => {
  const draws = [0.1, 0.9, 0.5, 0.3];
  let n = 0;
  const h = harness([OK], { random: () => draws[n++ % draws.length], ms: 700 });
  h.pacer.noteActivity();
  const jobs = Array.from({ length: 10 }, (_, i) => track(h.pacer.request(i % 2 ? ia(i) : bg(i))));
  await h.clock.advance(5 * SEC);
  h.pacer.noteActivity();
  jobs.push(...Array.from({ length: 10 }, (_, i) => track(h.pacer.request(i % 2 ? bg(10 + i) : ia(10 + i)))));
  await h.clock.advance(10 * MIN);

  assert.equal(h.calls.length, 20);
  jobs.forEach(assertAnswered);
  assert.equal(h.maxActive(), 1);
  assert.equal(gaps(h.calls).filter((gap) => !(gap >= 3 * SEC)).length, 0, 'every start is ≥ 3 s after the last end');
  h.pacer.close();
});

test('2 gaps run from the end of the previous request: background 6–12 s, interactive 3–5 s, also after a restart', async () => {
  for (const [random, bgGap, iaGap] of [
    [() => 0, 6000, 3000],
    [() => 0.9999999, 12_000, 5000],
  ] as const) {
    const h = harness([OK], { random });
    const jobs = [track(h.pacer.request(bg(1))), track(h.pacer.request(bg(2)))];
    await h.clock.advance(600 + bgGap);
    assert.equal(h.calls.length, 2, 'the second background request is in flight');
    h.pacer.noteActivity();
    jobs.push(track(h.pacer.request(ia(3))), track(h.pacer.request(ia(4))), track(h.pacer.request(bg(5))));
    await h.clock.advance(MIN);
    jobs.forEach(assertAnswered);
    assert.deepEqual(gaps(h.calls), [bgGap, iaGap, iaGap, bgGap]);
    h.pacer.close();
  }

  // A job submitted while the scheduler sleeps on a gap does not draw that gap again, so it can never shorten it.
  {
    const draws = [0.9, 0];
    const h = harness([OK], { random: () => draws.shift() ?? 0 });
    const jobs = [track(h.pacer.request(bg(1))), track(h.pacer.request(bg(2)))];
    await h.clock.advance(SEC);
    jobs.push(track(h.pacer.request(bg(3))));
    await h.clock.advance(MIN);
    jobs.forEach(assertAnswered);
    assert.deepEqual(gaps(h.calls), [11_400, 6000]);
    h.pacer.close();
  }

  // After a restart, the first request waits its gap after the last logged request (its start plus its duration).
  for (const [job, gap] of [
    [bg(1), 6000],
    [ia(1), 3000],
  ] as const) {
    const db = createTestDb();
    const clock = createFakeClock();
    const t0 = clock.now();
    logRequest(db, { at: t0 - 2000, lane: 'background', kind: 'saved_feed', status: 200, outcome: 'ok', ms: 800 });
    const last = lastRequestAt(db) as number;
    const h = harness([OK], { db, clock });
    h.pacer.noteActivity();
    const answered = track(h.pacer.request(job));
    await h.clock.advance(MIN);
    assertAnswered(answered);
    assert.equal(h.calls[0].start, last + 800 + gap);
    assert.ok(h.calls[0].start >= last + gap);
    h.pacer.close();
  }
});

test('3 with 3 background jobs queued, an interactive job (lane open) is the next request sent', async () => {
  const db = createTestDb();
  const clock = createFakeClock();
  const t0 = clock.now();
  logRequest(db, { at: t0 - 1000, lane: 'background', kind: 'saved_feed', status: 200, outcome: 'ok', ms: 0 });
  const h = harness([OK], { db, clock });
  const jobs = [1, 2, 3].map((n) => track(h.pacer.request(bg(n))));
  await h.clock.advance(SEC);
  assert.equal(h.calls.length, 0, 'the background lane is still waiting its 6 s gap');
  assert.equal(h.pacer.status().background.queued, 3);

  h.pacer.noteActivity();
  jobs.push(track(h.pacer.request(ia(9))));
  await h.clock.advance(MIN);
  jobs.forEach(assertAnswered);
  assert.deepEqual(
    h.calls.map((c) => c.path),
    [ia(9), bg(1), bg(2), bg(3)].map((j) => j.path),
  );
  assert.equal(h.calls[0].start, t0 + 2000, 'its own 3 s gap after the last request');
  h.pacer.close();
});

test('4 with no activity in the last 120 s, an interactive request rejects at once with idle', async () => {
  const h = harness([OK]);
  const early = track(h.pacer.request(ia(1)));
  await h.clock.advance(0);
  assertRejected(early, IgUnavailableError, { reason: 'idle', retryAt: null });
  assert.equal(h.pacer.status().interactive.open, false);

  h.pacer.noteActivity();
  assert.equal(h.pacer.status().interactive.open, true);
  const works = track(h.pacer.request(ia(2)));
  await h.clock.advance(SEC);
  assert.deepEqual(works.value, OK_DATA);

  await h.clock.advance(2 * MIN - SEC);
  assert.equal(h.pacer.status().interactive.open, false, 'closed exactly 120 s after the activity');
  const late = track(h.pacer.request(ia(3)));
  await h.clock.advance(0);
  assertRejected(late, IgUnavailableError, { reason: 'idle' });

  // A job whose lane closes while it waits for its gap rejects when its turn comes.
  h.pacer.noteActivity();
  await h.clock.advance(117 * SEC);
  const first = track(h.pacer.request(ia(4)));
  const second = track(h.pacer.request(ia(5)));
  await h.clock.advance(10 * SEC);
  assertAnswered(first);
  assertRejected(second, IgUnavailableError, { reason: 'idle' });
  assert.equal(h.calls.length, 2);
  h.pacer.close();
});

test('5 budgets: background waits for its rolling window to free up, interactive rejects with budget and retryAt', async () => {
  // 300 background requests within the hour: the next one waits until the oldest drops out.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const oldest = clock.now() - 59 * MIN;
    seed(db, 300, (i) => oldest + i * 10 * SEC);
    const h = harness([OK], { db, clock });
    assert.equal(h.pacer.status().background.usedHour, 300);
    assert.equal(h.pacer.status().background.resetAt, oldest + HOUR);
    const job = track(h.pacer.request(bg(1)));
    await h.clock.advance(MIN - 1);
    assert.equal(h.calls.length, 0);
    assert.equal(h.pacer.status().background.queued, 1);
    await h.clock.advance(1);
    assert.equal(h.calls[0]?.start, oldest + HOUR);
    await h.clock.advance(SEC);
    assertAnswered(job);
    h.pacer.close();
  }
  // 1,500 background requests within 24 h, none in the last hour: it waits for the day window.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const oldest = clock.now() - 23 * HOUR;
    seed(db, 1500, (i) => oldest + i * 30 * SEC);
    const h = harness([OK], { db, clock });
    const { usedHour, usedToday, resetAt } = h.pacer.status().background;
    assert.deepEqual({ usedHour, usedToday, resetAt }, { usedHour: 0, usedToday: 1500, resetAt: oldest + DAY });
    track(h.pacer.request(bg(1)));
    await h.clock.advance(HOUR - 1);
    assert.equal(h.calls.length, 0);
    await h.clock.advance(1);
    assert.equal(h.calls.length, 1);
    h.pacer.close();
  }
  // 600 interactive requests within 24 h: rejected at once; the background lane has its own budget.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const oldest = clock.now() - 20 * HOUR;
    seed(db, 600, (i) => oldest + i * MIN, { lane: 'interactive', kind: 'media_info' });
    const h = harness([OK], { db, clock });
    h.pacer.noteActivity();
    const refused = track(h.pacer.request(ia(1)));
    await h.clock.advance(0);
    assertRejected(refused, IgUnavailableError, { reason: 'budget', retryAt: oldest + DAY });
    assert.equal(h.pacer.status().interactive.resetAt, oldest + DAY);
    const background = track(h.pacer.request(bg(2)));
    await h.clock.advance(SEC);
    assertAnswered(background);
    h.pacer.close();
  }
  // The 600th was the one in flight: the job queued behind it rejects when its turn comes.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    seed(db, 599, (i) => clock.now() - HOUR + i * SEC, { lane: 'interactive', kind: 'media_info' });
    const h = harness([OK], { db, clock });
    h.pacer.noteActivity();
    const first = track(h.pacer.request(ia(1)));
    const second = track(h.pacer.request(ia(2)));
    await h.clock.advance(10 * SEC);
    assertAnswered(first);
    assertRejected(second, IgUnavailableError, { reason: 'budget' });
    assert.equal(h.calls.length, 1);
    h.pacer.close();
  }
});

test('6 429: every lane waits 60 s, then 120 s; three in a row pause; a success resets the streak; the wait caps at 30 min', async () => {
  // Background is retried after each wait; interactive rejects with rate_limited and retryAt.
  {
    const h = harness([SLOW_DOWN, SLOW_DOWN, OK]);
    const job = track(h.pacer.request(bg(1)));
    await h.clock.advance(SEC);
    const until = (h.calls[0].end as number) + MIN;
    assert.equal(h.pacer.status().backoffUntil, until);
    h.pacer.noteActivity();
    const held = track(h.pacer.request(ia(2)));
    await h.clock.advance(0);
    assertRejected(held, IgUnavailableError, { reason: 'rate_limited', retryAt: until });
    await h.clock.advance(5 * MIN);
    assert.deepEqual(gaps(h.calls), [MIN, 2 * MIN]);
    assert.deepEqual(job.value, OK_DATA);
    assert.deepEqual([h.pacer.status().backoffUntil, h.pacer.status().pause], [null, null]);
    h.pacer.close();
  }
  {
    const h = harness([SLOW_DOWN]);
    h.pacer.noteActivity();
    const job = track(h.pacer.request(ia(1)));
    await h.clock.advance(SEC);
    assertRejected(job, IgUnavailableError, { reason: 'rate_limited', retryAt: (h.calls[0].end as number) + MIN });
    assert.equal(h.calls.length, 1);
    h.pacer.close();
  }
  // The third in a row pauses (kind rate_limit, persisted); everything waiting rejects with paused.
  {
    const h = harness([SLOW_DOWN]);
    const jobs = [track(h.pacer.request(bg(1))), track(h.pacer.request(bg(2)))];
    await h.clock.advance(4 * MIN);
    assert.deepEqual(gaps(h.calls), [MIN, 2 * MIN]);
    for (const job of jobs) assertRejected(job, IgUnavailableError, { reason: 'paused' });
    assert.equal(h.pacer.status().pause?.kind, 'rate_limit');
    assert.equal(h.pacer.status().backoffUntil, (h.calls[2].end as number) + 4 * MIN);
    h.pacer.close();
    const reopened = harness([OK], { db: h.db, clock: h.clock });
    assert.equal(reopened.pacer.status().pause?.kind, 'rate_limit');
    reopened.pacer.close();
  }
  // A success in between resets the streak: the next 429 waits 60 s again, and nothing pauses.
  {
    const h = harness([SLOW_DOWN, OK, SLOW_DOWN, SLOW_DOWN, OK]);
    const jobs = [track(h.pacer.request(bg(1))), track(h.pacer.request(bg(2)))];
    await h.clock.advance(10 * MIN);
    jobs.forEach(assertAnswered);
    assert.deepEqual(gaps(h.calls), [MIN, 6 * SEC, MIN, 2 * MIN]);
    assert.equal(h.pacer.status().pause, null);
    h.pacer.close();
  }
  // The wait keeps doubling across resumes, up to 30 min; every 429 after the third pauses again.
  {
    const h = harness([SLOW_DOWN]);
    track(h.pacer.request(bg(0)));
    await h.clock.advance(4 * MIN);
    for (let i = 1; i <= 5; i++) {
      const wait = (h.pacer.status().backoffUntil as number) - h.clock.now();
      h.pacer.resume();
      track(h.pacer.request(bg(i)));
      await h.clock.advance(wait + SEC);
      assert.equal(h.pacer.status().pause?.kind, 'rate_limit');
    }
    assert.deepEqual(
      gaps(h.calls),
      [1, 2, 4, 8, 16, 30, 30].map((m) => m * MIN),
    );
    assert.equal(h.pacer.status().backoffUntil, (h.calls[7].end as number) + 1_800_000);
    h.pacer.close();
  }
  // After a restart, a 429 as the newest logged request still holds the lanes, and the streak starts at 1 (P31).
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const at = clock.now() - 10 * SEC;
    logRequest(db, { at, lane: 'background', kind: 'saved_feed', status: 429, outcome: 'rate_limited', ms: 400 });
    const h = harness([SLOW_DOWN, OK], { db, clock });
    assert.equal(h.pacer.status().backoffUntil, at + 400 + MIN);
    track(h.pacer.request(bg(1)));
    await h.clock.advance(5 * MIN);
    assert.equal(h.calls[0].start, at + 400 + MIN);
    assert.deepEqual(gaps(h.calls), [2 * MIN], 'the second 429 in a row waits 120 s');
    h.pacer.close();
  }
});

test('6b a restart keeps the 429 streak and its doubled wait (P31a)', async () => {
  const past = (db: ReturnType<typeof createTestDb>, at: number, outcome: 'ok' | 'rate_limited' | 'transient') =>
    logRequest(db, { at, lane: 'background', kind: 'saved_feed', status: outcome === 'ok' ? 200 : 429, outcome, ms: 400 });
  // (a) Two 429s in a row before the restart: it holds 120 s after the last one ends, and the next 429 pauses.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const last = clock.now() - 10 * SEC;
    past(db, last - 200 * SEC, 'rate_limited');
    past(db, last, 'rate_limited');
    const h = harness([SLOW_DOWN], { db, clock });
    assert.equal(h.pacer.status().backoffUntil, last + 400 + 2 * MIN);
    const job = track(h.pacer.request(bg(1)));
    await h.clock.advance(5 * MIN);
    assert.equal(h.calls[0].start, last + 400 + 2 * MIN);
    assert.equal(h.calls.length, 1);
    assertRejected(job, IgUnavailableError, { reason: 'paused' });
    assert.equal(h.pacer.status().pause?.kind, 'rate_limit', 'the third 429 in a row pauses, restart or not');
    h.pacer.close();
  }
  // As live, only an ok answer ends a streak: a transient answer between two 429s does not.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const last = clock.now() - 10 * SEC;
    past(db, last - 300 * SEC, 'rate_limited');
    past(db, last - 100 * SEC, 'transient');
    past(db, last, 'rate_limited');
    const h = harness([OK], { db, clock });
    assert.equal(h.pacer.status().backoffUntil, last + 400 + 2 * MIN);
    h.pacer.close();
  }
  // (b) 429s before a newer ok answer: no wait at all.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const t0 = clock.now();
    past(db, t0 - 300 * SEC, 'rate_limited');
    past(db, t0 - 200 * SEC, 'rate_limited');
    past(db, t0 - 100 * SEC, 'ok');
    const h = harness([SLOW_DOWN, OK], { db, clock });
    assert.equal(h.pacer.status().backoffUntil, null);
    track(h.pacer.request(bg(1)));
    await h.clock.advance(5 * MIN);
    assert.equal(h.calls[0].start, t0, 'sent at once');
    assert.deepEqual(gaps(h.calls), [MIN], 'the next 429 is the first of a new streak');
    h.pacer.close();
  }
  // (c) A long streak waits the 30 min cap, not more.
  {
    const db = createTestDb();
    const clock = createFakeClock();
    const last = clock.now() - 10 * SEC;
    for (let i = 7; i >= 0; i--) past(db, last - i * 10 * SEC, 'rate_limited');
    const h = harness([OK], { db, clock });
    assert.equal(h.pacer.status().backoffUntil, last + 400 + 1_800_000);
    h.pacer.close();
  }
});
