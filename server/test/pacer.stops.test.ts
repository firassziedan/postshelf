import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hardStopReason } from '../src/instagram/classify.ts';
import { BridgeUnavailableError, IgHardStopError, IgRequestError, IgUnavailableError } from '../src/instagram/errors.ts';
import { logRequest } from '../src/instagram/requestLog.ts';
import { createTestDb } from './helpers.ts';
import { createFakeClock } from './support/fakeClock.ts';
import { BROKEN, CHECKPOINT, DAY, GONE, HOUR, MIN, OK, OK_DATA, SEC, SLOW_DOWN } from './support/pacerHarness.ts';
import { assertAnswered, assertRejected, bg, gaps, harness, ia, rows, track } from './support/pacerHarness.ts';

// How the pacer stops and fails: hard stops, user pauses, transient answers, an unavailable bridge, the one-row-per-
// request log, cancelling, close() and onChange. The pacing itself is in pacer.test.ts.

test('7 a checkpoint_required answer stops every lane, rejects the queue, persists, and resume() clears it', async () => {
  const words = hardStopReason('checkpoint_required');
  const h = harness([CHECKPOINT, OK]);
  const first = track(h.pacer.request(bg(1)));
  await h.clock.advance(100);
  h.pacer.noteActivity();
  const queued = [bg(2), bg(3), ia(4)].map((job) => track(h.pacer.request(job)));
  await h.clock.advance(SEC);

  assertRejected(first, IgHardStopError, { reason: words });
  for (const job of queued) assertRejected(job, IgUnavailableError, { reason: 'paused', retryAt: null });
  const pause = { kind: 'hard_stop', reason: words, at: h.calls[0].end };
  assert.deepEqual(h.pacer.status().pause, pause);
  assert.deepEqual(
    rows(h.db).map((r) => [r.status, r.outcome]),
    [[400, 'hard_stop']],
  );
  const later = track(h.pacer.request(bg(5)));
  await h.clock.advance(DAY);
  assertRejected(later, IgUnavailableError, { reason: 'paused' });
  assert.equal(h.calls.length, 1, 'the transport stays idle');
  h.pacer.close();

  // A new pacer over the same database starts paused, and resume() there clears it.
  const again = harness([OK], { db: h.db, clock: h.clock });
  assert.deepEqual(again.pacer.status().pause, pause);
  const refused = track(again.pacer.request(bg(6)));
  await again.clock.advance(0);
  assertRejected(refused, IgUnavailableError, { reason: 'paused' });
  again.pacer.resume();
  assert.equal(again.pacer.status().pause, null);
  assert.equal(again.db.prepare("SELECT value FROM settings WHERE key = 'ig.pause'").get(), undefined);
  const resumed = track(again.pacer.request(bg(7)));
  await again.clock.advance(MIN);
  assertAnswered(resumed);
  again.pacer.close();

  // The bridge calls hardStop() while a request is in flight: that request rejects with the reason and logs hard_stop.
  const b = harness(['hang']);
  const inFlight = track(b.pacer.request(bg(1)));
  await b.clock.advance(SEC);
  const reason = 'Chrome is logged into a different Instagram account than the one this library is linked to.';
  b.pacer.hardStop(reason);
  await b.clock.advance(0);
  assertRejected(inFlight, IgHardStopError, { reason });
  assert.equal(b.calls[0].signal.aborted, true);
  assert.deepEqual(
    rows(b.db).map((r) => r.outcome),
    ['hard_stop'],
  );
  assert.deepEqual(b.pacer.status().pause, { kind: 'hard_stop', reason, at: b.clock.now() });
  b.pacer.close();
});

test('8 a user pause persists across a restart and is resumed the same way', async () => {
  const h = harness([OK]);
  const inFlight = track(h.pacer.request(bg(1)));
  const queued = track(h.pacer.request(bg(2)));
  await h.clock.advance(100);
  h.pacer.pause();
  await h.clock.advance(SEC);
  assert.deepEqual(inFlight.value, OK_DATA, 'the request already sent still answers');
  assertRejected(queued, IgUnavailableError, { reason: 'paused' });
  const pause = h.pacer.status().pause;
  assert.equal(pause?.kind, 'user');
  h.pacer.noteActivity();
  const refused = [track(h.pacer.request(bg(3))), track(h.pacer.request(ia(4)))];
  await h.clock.advance(HOUR);
  for (const job of refused) assertRejected(job, IgUnavailableError, { reason: 'paused' });
  assert.equal(h.calls.length, 1);
  h.pacer.close();

  const again = harness([OK], { db: h.db, clock: h.clock });
  assert.deepEqual(again.pacer.status().pause, pause);
  again.pacer.resume();
  assert.equal(again.pacer.status().pause, null);
  const resumed = track(again.pacer.request(bg(5)));
  await again.clock.advance(MIN);
  assertAnswered(resumed);

  // A user pause never hides a hard stop's reason.
  again.pacer.hardStop('Instagram said: stop.');
  again.pacer.pause();
  assert.equal(again.pacer.status().pause?.reason, 'Instagram said: stop.');
  again.pacer.close();

  // Pausing while the scheduler sleeps on a gap rejects the waiting job at once and leaves no sleep behind.
  const p = harness([OK]);
  track(p.pacer.request(bg(1)));
  const waiting = track(p.pacer.request(bg(2)));
  await p.clock.advance(SEC);
  p.pacer.pause();
  await p.clock.advance(0);
  assertRejected(waiting, IgUnavailableError, { reason: 'paused' });
  assert.equal(p.clock.pending(), 0);
  p.pacer.resume();
  const next = track(p.pacer.request(bg(3)));
  await p.clock.advance(MIN);
  assertAnswered(next);
  assert.deepEqual(gaps(p.calls), [6000], 'resuming does not skip the gap');
  p.pacer.close();
});

test('9 transient answers: background retries twice 60 s apart, interactive rejects at once, 30 s timeout', async () => {
  {
    const h = harness([BROKEN]);
    const job = track(h.pacer.request(bg(1)));
    await h.clock.advance(5 * MIN);
    assertRejected(job, IgRequestError, { reason: 'http_500' });
    assert.deepEqual(gaps(h.calls), [MIN, MIN]);
    assert.deepEqual(
      rows(h.db).map((r) => [r.status, r.outcome]),
      Array(3).fill([500, 'transient']),
    );
    assert.equal(h.pacer.status().background.usedHour, 3, 'every attempt counts');
    h.pacer.close();
  }
  {
    const h = harness([BROKEN]);
    h.pacer.noteActivity();
    const job = track(h.pacer.request(ia(1)));
    await h.clock.advance(SEC);
    assertRejected(job, IgRequestError, { reason: 'http_500' });
    await h.clock.advance(5 * MIN);
    assert.equal(h.calls.length, 1);
    h.pacer.close();
  }
  {
    const h = harness(['hang']);
    h.pacer.noteActivity();
    const job = track(h.pacer.request(ia(1)));
    await h.clock.advance(30 * SEC - 1);
    assert.equal(job.done, false);
    await h.clock.advance(1);
    assertRejected(job, IgRequestError, { reason: 'timeout' });
    assert.equal(h.calls[0].signal.aborted, true);
    assert.deepEqual(rows(h.db), [
      { at: h.calls[0].start, lane: 'interactive', kind: 'media_info', status: 0, outcome: 'timeout', ms: 30 * SEC },
    ]);
    h.pacer.close();
  }
  // Any other transport failure may have reached Instagram: logged as a timeout, counted, and retried.
  {
    const h = harness([new BridgeUnavailableError('timeout'), new Error('socket closed'), OK]);
    const job = track(h.pacer.request(bg(1)));
    await h.clock.advance(5 * MIN);
    assertAnswered(job);
    assert.deepEqual(
      rows(h.db).map((r) => [r.status, r.outcome]),
      [
        [0, 'timeout'],
        [0, 'timeout'],
        [200, 'ok'],
      ],
    );
    assert.deepEqual(gaps(h.calls), [MIN, MIN]);
    h.pacer.close();
  }
});

test('10 BridgeUnavailableError: background stays queued unlogged until wake(); interactive rejects not_connected', async () => {
  {
    const h = harness((n) => (n === 0 ? new BridgeUnavailableError('not_connected') : OK));
    const jobs = [track(h.pacer.request(bg(1))), track(h.pacer.request(bg(2)))];
    await h.clock.advance(HOUR);
    assert.equal(h.calls.length, 1);
    assert.equal(h.pacer.status().background.queued, 2);
    assert.deepEqual(rows(h.db), []);
    assert.ok(jobs.every((j) => !j.done));
    h.pacer.wake();
    await h.clock.advance(MIN);
    jobs.forEach(assertAnswered);
    assert.deepEqual(
      h.calls.map((c) => c.path),
      [bg(1), bg(1), bg(2)].map((j) => j.path),
    );
    assert.equal(rows(h.db).length, 2);
    h.pacer.close();
  }
  {
    const h = harness((n) => new BridgeUnavailableError(n === 0 ? 'not_connected' : 'no_tab'));
    h.pacer.noteActivity();
    const first = track(h.pacer.request(ia(1)));
    await h.clock.advance(SEC);
    assertRejected(first, IgUnavailableError, { reason: 'not_connected', retryAt: null });
    const second = track(h.pacer.request(ia(2)));
    await h.clock.advance(0);
    assertRejected(second, IgUnavailableError, { reason: 'not_connected' });
    assert.equal(h.calls.length, 1, 'no new try before the bridge is back');
    h.pacer.wake();
    const third = track(h.pacer.request(ia(3)));
    await h.clock.advance(SEC);
    assertRejected(third, IgUnavailableError, { reason: 'not_connected' });
    assert.equal(h.calls.length, 2);
    assert.deepEqual(rows(h.db), []);
    h.pacer.close();
  }
});

test('11 every request sent logs exactly one row, with the keys id, at, lane, kind, status, outcome, ms', async () => {
  const h = harness([OK, GONE, BROKEN, new BridgeUnavailableError('not_connected'), SLOW_DOWN]);
  h.pacer.noteActivity();
  const jobs = [];
  for (let i = 0; i < 5; i++) {
    jobs.push(track(h.pacer.request(ia(i))));
    await h.clock.advance(10 * SEC);
    if (i === 3) h.pacer.wake();
  }
  assert.deepEqual(jobs[0].value, OK_DATA);
  assert.deepEqual(jobs[1].value, { type: 'unavailable', reason: 'Media not found or unavailable' });
  assert.ok(jobs.slice(2).every((j) => j.error !== undefined));

  const raw = h.db.prepare('SELECT * FROM ig_requests ORDER BY id').all() as Record<string, unknown>[];
  assert.equal(raw.length, 4, 'the attempt that never left (not_connected) has no row');
  for (const row of raw) assert.deepEqual(Object.keys(row), ['id', 'at', 'lane', 'kind', 'status', 'outcome', 'ms']);
  const sent = h.calls.filter((_, i) => i !== 3);
  const statuses = [200, 404, 500, 429];
  const outcomes = ['ok', 'unavailable', 'transient', 'rate_limited'];
  assert.deepEqual(
    rows(h.db),
    sent.map((c, i) => ({
      at: c.start,
      lane: 'interactive',
      kind: 'media_info',
      status: statuses[i],
      outcome: outcomes[i],
      ms: (c.end as number) - c.start,
    })),
  );
  h.pacer.close();
});

test('12 an aborted queued job rejects cancelled and is never sent; an in-flight one has its transport signal aborted', async () => {
  const h = harness([OK], { ms: 5 * SEC });
  const first = track(h.pacer.request(bg(1)));
  const queuedAbort = new AbortController();
  const queued = track(h.pacer.request(bg(2), queuedAbort.signal));
  await h.clock.advance(SEC);
  queuedAbort.abort();
  await h.clock.advance(0);
  assertRejected(queued, IgUnavailableError, { reason: 'cancelled' });
  assert.equal(h.pacer.status().background.queued, 0);

  const flightAbort = new AbortController();
  const third = track(h.pacer.request(bg(3), flightAbort.signal));
  await h.clock.advance(11 * SEC);
  assert.equal(h.calls.length, 2, 'the third job is in flight');
  flightAbort.abort();
  await h.clock.advance(0);
  assert.equal(h.calls[1].signal.aborted, true);
  assertRejected(third, IgUnavailableError, { reason: 'cancelled' });

  const fourth = track(h.pacer.request(bg(4), AbortSignal.abort()));
  await h.clock.advance(MIN);
  assertRejected(fourth, IgUnavailableError, { reason: 'cancelled' });
  assertAnswered(first);
  assert.deepEqual(
    h.calls.map((c) => c.path),
    [bg(1), bg(3)].map((j) => j.path),
    'the cancelled jobs were never sent',
  );
  assert.deepEqual(
    rows(h.db).map((r) => [r.status, r.outcome, r.ms]),
    [
      [200, 'ok', 5 * SEC],
      [0, 'timeout', SEC],
    ],
    'the aborted request may have reached Instagram, so it counts',
  );
  h.pacer.close();

  // An abort landing at the very moment the job's gap ends (and before the scheduler wakes) still wins: never sent.
  const r = harness([OK]);
  const raceAbort = new AbortController();
  void r.clock.sleep(500 + 6000).then(() => raceAbort.abort());
  track(r.pacer.request(bg(1)));
  const racing = track(r.pacer.request(bg(2), raceAbort.signal));
  await r.clock.advance(MIN);
  assertRejected(racing, IgUnavailableError, { reason: 'cancelled' });
  assert.deepEqual(
    r.calls.map((c) => c.path),
    [bg(1).path],
  );
  assert.equal(r.clock.pending(), 0);
  r.pacer.close();
});

test('close() rejects every queued job, aborts the one in flight, and leaves no timer behind', async () => {
  const h = harness(['hang']);
  h.pacer.noteActivity();
  const inFlight = track(h.pacer.request(bg(1)));
  const queued = [track(h.pacer.request(bg(2))), track(h.pacer.request(ia(3)))];
  await h.clock.advance(SEC);
  h.pacer.close();
  await h.clock.advance(0);
  for (const job of [inFlight, ...queued]) assertRejected(job, IgUnavailableError, { reason: 'cancelled' });
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.clock.pending(), 0, 'no sleep outlives close()');
  assert.equal(rows(h.db).length, 1, 'the request already sent still counts');
  const after = track(h.pacer.request(bg(4)));
  await h.clock.advance(HOUR);
  assertRejected(after, IgUnavailableError, { reason: 'cancelled' });
  assert.equal(h.calls.length, 1);

  // Closing while the scheduler sleeps on a gap clears that sleep too.
  const g = harness([OK]);
  track(g.pacer.request(bg(1)));
  const waiting = track(g.pacer.request(bg(2)));
  await g.clock.advance(SEC);
  g.pacer.close();
  await g.clock.advance(0);
  assertRejected(waiting, IgUnavailableError, { reason: 'cancelled' });
  assert.equal(g.clock.pending(), 0);
});

test('onChange fires after each state change, with the new state already visible', async () => {
  const h = harness([new BridgeUnavailableError('not_connected'), OK]);
  const last = () => h.seen.at(-1);
  h.pacer.noteActivity();
  assert.equal(last()?.interactive.open, true);
  const job = track(h.pacer.request(bg(1)));
  assert.equal(last()?.inFlight, true);
  await h.clock.advance(0);
  assert.deepEqual([last()?.inFlight, last()?.background.queued], [false, 1]);
  h.pacer.wake();
  assert.equal(last()?.inFlight, true);
  await h.clock.advance(SEC);
  assertAnswered(job);
  assert.deepEqual([last()?.inFlight, last()?.background.usedHour], [false, 1]);
  h.pacer.pause();
  assert.equal(last()?.pause?.kind, 'user');
  h.pacer.resume();
  assert.equal(last()?.pause, null);
  h.pacer.hardStop('Instagram said: stop.');
  assert.equal(last()?.pause?.kind, 'hard_stop');
  h.pacer.close();
});

test('at creation the pacer drops log rows older than 30 days, and an unreadable saved pause stays a pause', () => {
  const db = createTestDb();
  const clock = createFakeClock();
  const t0 = clock.now();
  for (const at of [t0 - 31 * DAY, t0 - 29 * DAY])
    logRequest(db, { at, lane: 'background', kind: 'saved_feed', status: 200, outcome: 'ok', ms: 0 });
  db.prepare("INSERT INTO settings (key, value) VALUES ('ig.pause', 'not json')").run();
  const h = harness([OK], { db, clock });
  assert.deepEqual(
    rows(db).map((r) => r.at),
    [t0 - 29 * DAY],
  );
  assert.equal(h.pacer.status().pause?.kind, 'hard_stop');
  h.pacer.close();
});
