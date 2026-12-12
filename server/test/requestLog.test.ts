import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IgRequestEntry } from '../../shared/instagram.ts';
import {
  countSince,
  lastRequestAt,
  logRequest,
  oldestSince,
  pruneRequestLog,
  rateLimitStreak,
  recentRequests,
} from '../src/instagram/requestLog.ts';
import { createTestDb } from './helpers.ts';

const entry = (over: Partial<IgRequestEntry> = {}): IgRequestEntry => ({
  at: 1000,
  lane: 'background',
  kind: 'saved_feed',
  status: 200,
  outcome: 'ok',
  ms: 400,
  ...over,
});

test('an empty log has no last request, no counts and no recent entries', () => {
  const db = createTestDb();
  assert.equal(lastRequestAt(db), null);
  assert.equal(countSince(db, 'background', 0), 0);
  assert.equal(oldestSince(db, 'interactive', 0), null);
  assert.deepEqual(recentRequests(db, 10), []);
});

test('a logged request comes back as exactly an IgRequestEntry, newest first', () => {
  const db = createTestDb();
  logRequest(db, entry({ at: 1000 }));
  logRequest(db, entry({ at: 3000, lane: 'interactive', kind: 'media_info', status: 429, outcome: 'rate_limited', ms: 12 }));
  logRequest(db, entry({ at: 2000, status: 0, outcome: 'timeout', ms: 30_000 }));

  const recent = recentRequests(db, 2);
  assert.deepEqual(recent, [
    { at: 3000, lane: 'interactive', kind: 'media_info', status: 429, outcome: 'rate_limited', ms: 12 },
    { at: 2000, lane: 'background', kind: 'saved_feed', status: 0, outcome: 'timeout', ms: 30_000 },
  ]);
  assert.deepEqual(Object.keys(recent[0]).sort(), ['at', 'kind', 'lane', 'ms', 'outcome', 'status']);
  assert.equal(Object.getPrototypeOf(recent[0]), Object.prototype, 'a plain object, not a raw row');
  assert.equal(recentRequests(db, 50).length, 3);
  assert.deepEqual(recentRequests(db, 0), []);
  assert.deepEqual(recentRequests(db, -1), [], 'a negative limit is not "no limit"');
  assert.equal(lastRequestAt(db), 3000);
});

test('the table stores time, lane, kind, status, outcome and duration only', () => {
  const db = createTestDb();
  logRequest(db, entry());
  const row = db.prepare('SELECT * FROM ig_requests').get() as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ['at', 'id', 'kind', 'lane', 'ms', 'outcome', 'status']);
});

test('counts and the oldest row are per lane and strictly after the given time', () => {
  const db = createTestDb();
  for (const at of [100, 200, 300]) logRequest(db, entry({ at }));
  logRequest(db, entry({ at: 250, lane: 'interactive' }));

  assert.equal(countSince(db, 'background', 0), 3);
  assert.equal(countSince(db, 'background', 100), 2, 'a row exactly at the boundary has left the window');
  assert.equal(countSince(db, 'background', 300), 0);
  assert.equal(countSince(db, 'interactive', 0), 1);
  assert.equal(oldestSince(db, 'background', 0), 100);
  assert.equal(oldestSince(db, 'background', 100), 200);
  assert.equal(oldestSince(db, 'background', 300), null);
  assert.equal(oldestSince(db, 'interactive', 0), 250);
});

test('pruning deletes the rows before the cutoff and keeps the rest', () => {
  const db = createTestDb();
  for (const at of [100, 200, 300]) logRequest(db, entry({ at }));
  pruneRequestLog(db, 200);
  assert.deepEqual(
    recentRequests(db, 10).map((e) => e.at),
    [300, 200],
  );
});

test('the 429 streak counts the rate_limited rows after the newest ok row, in either lane', () => {
  const db = createTestDb();
  assert.equal(rateLimitStreak(db), 0);
  logRequest(db, entry({ at: 100, outcome: 'rate_limited', status: 429 }));
  logRequest(db, entry({ at: 200, outcome: 'rate_limited', status: 429, lane: 'interactive' }));
  assert.equal(rateLimitStreak(db), 2, 'no ok row yet: every 429 counts');
  logRequest(db, entry({ at: 300, outcome: 'ok' }));
  assert.equal(rateLimitStreak(db), 0);
  logRequest(db, entry({ at: 300, outcome: 'rate_limited', status: 429 }));
  logRequest(db, entry({ at: 400, outcome: 'transient', status: 500 }));
  logRequest(db, entry({ at: 500, outcome: 'rate_limited', status: 429, lane: 'interactive' }));
  assert.equal(rateLimitStreak(db), 2, 'a 429 logged after an ok at the same ms counts; a transient row does not end it');
});
