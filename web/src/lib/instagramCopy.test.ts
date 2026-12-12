import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BridgeState, PacerStatus, Playback, ProbeReport, SyncStatus } from '../../../shared/instagram.ts';
import {
  accountLine,
  bridgeLine,
  budgetLine,
  budgetMessage,
  countdown,
  kindLabel,
  laneLabel,
  outcomeLabel,
  pauseMessage,
  playbackLine,
  probeLine,
  slowDownMessage,
  syncLine,
  syncNote,
  tabLine,
} from './instagramCopy.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const n = (value: number) => value.toLocaleString();

test("a pause reads with its reason; the user's own pause says so plainly", () => {
  assert.equal(pauseMessage({ kind: 'user', reason: 'Paused by you.', at: 0 }), 'Instagram paused by you.');
  assert.equal(
    pauseMessage({
      kind: 'hard_stop',
      reason: "Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume.",
      at: 0,
    }),
    "Instagram paused — Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume.",
  );
  assert.equal(
    pauseMessage({ kind: 'rate_limit', reason: 'Instagram asked to slow down three times in a row.', at: 0 }),
    'Instagram paused — Instagram asked to slow down three times in a row.',
  );
});

test('countdown: hours and minutes left, rounded up so a wait never reads 0:00 before it ends', () => {
  assert.equal(countdown(5 * MIN, 0), '0:05');
  assert.equal(countdown(83 * MIN, 0), '1:23');
  assert.equal(countdown(23 * HOUR + 59 * MIN, 0), '23:59');
  assert.equal(countdown(5 * MIN - 1, 0), '0:05');
  assert.equal(countdown(1000, 0), '0:01');
  assert.equal(countdown(10 * HOUR, 10 * HOUR), '0:00');
  assert.equal(countdown(0, 5 * MIN), '0:00', 'a time that has passed');
  assert.equal(countdown(1_700_000_000_000 + 2 * HOUR, 1_700_000_000_000), '2:00');
});

test('the budget and slow-down waits name their countdown', () => {
  assert.equal(budgetMessage(83 * MIN, 0), 'Waiting on Instagram (budget resets in 1:23)');
  assert.equal(slowDownMessage(5 * MIN, 0), 'Instagram asked to slow down. Requests start again in 0:05.');
});

const bridge = (over: Partial<BridgeState> = {}): BridgeState => ({
  paired: false,
  connected: false,
  tabReady: false,
  extensionVersion: null,
  igUserId: null,
  boundAccount: null,
  userAgent: null,
  ...over,
});

test('the bridge lines: the extension, its Instagram tab, the linked account', () => {
  assert.equal(bridgeLine(bridge()), 'Not paired yet. Paste the code and the port into PostShelf Bridge, then press Pair.');
  assert.equal(bridgeLine(bridge(), false), 'Not paired yet.', 'a page on plain http has no code to paste (L11)');
  const paired: [BridgeState, string][] = [
    [bridge({ paired: true }), 'Not connected. PostShelf Bridge connects by itself while Chrome is open.'],
    [bridge({ paired: true, connected: true, extensionVersion: '0.2.0' }), 'Connected (PostShelf Bridge 0.2.0)'],
    [bridge({ paired: true, connected: true }), 'Connected'],
  ];
  for (const [state, line] of paired) {
    assert.equal(bridgeLine(state), line);
    assert.equal(bridgeLine(state, false), line, 'the same on plain http (L11)');
  }

  assert.equal(tabLine(bridge()), 'Unknown while PostShelf Bridge is not connected.');
  assert.equal(tabLine(bridge({ connected: true, tabReady: true })), 'Ready');
  assert.equal(tabLine(bridge({ connected: true })), 'None open yet. PostShelf Bridge opens one, pinned, when it needs one.');

  assert.equal(
    accountLine(bridge()),
    'None yet. The first answer from Instagram links this library to the account Chrome is logged into.',
  );
  assert.equal(accountLine(bridge({ boundAccount: '111', igUserId: '111' })), '111');
  assert.equal(
    accountLine(bridge({ boundAccount: '111', igUserId: '222' })),
    '111 — Chrome is logged into another account (222).',
  );
});

const pacer = (over: Partial<PacerStatus> = {}): PacerStatus => ({
  pause: null,
  backoffUntil: null,
  inFlight: false,
  interactive: { open: false, usedToday: 12, perDay: 600, resetAt: null, queued: 0 },
  background: { usedHour: 40, perHour: 300, usedToday: 140, perDay: 1500, resetAt: null, queued: 0 },
  ...over,
});

test("the day's budgets in one line", () => {
  assert.equal(
    budgetLine(pacer()),
    `Today: 12 of ${n(600)} while you watch · 140 of ${n(1500)} in the background · 40 of ${n(300)} this hour`,
  );
});

test('the request table words', () => {
  assert.equal(laneLabel('interactive'), 'While you watch');
  assert.equal(laneLabel('background'), 'Background');
  assert.equal(kindLabel('saved_feed'), 'Saved posts page');
  assert.equal(kindLabel('media_info'), 'Post info');
  assert.equal(kindLabel('probe'), 'Test');
  assert.equal(outcomeLabel('ok'), 'OK');
  assert.equal(outcomeLabel('unavailable'), 'Not available');
  assert.equal(outcomeLabel('rate_limited'), 'Asked to slow down');
  assert.equal(outcomeLabel('hard_stop'), 'Stopped everything');
  assert.equal(outcomeLabel('transient'), 'No proper answer');
  assert.equal(outcomeLabel('timeout'), 'No answer');
});

const report = (over: Partial<ProbeReport> = {}): ProbeReport => ({
  at: 0,
  requests: 1,
  igUserIdReadable: true,
  pages: [],
  mediaInfo: [],
  expiryHours: { image: null, video: null },
  cdn: [],
  stopped: null,
  ...over,
});
const page = (itemCount: number): ProbeReport['pages'][number] => ({
  status: 200,
  ms: 800,
  itemCount,
  moreAvailable: true,
  hasNextMaxId: true,
  pageKeys: [],
  itemKeys: [],
  mediaKeys: [],
  savedTimeCandidates: [],
  mediaTypes: {},
  oldestTakenAt: null,
});

test('the test connection result in a sentence', () => {
  assert.equal(probeLine(report({ pages: [page(50)] })), 'Instagram answered: 50 posts on the first page.');
  assert.equal(probeLine(report({ pages: [page(1)] })), 'Instagram answered: 1 post on the first page.');
  assert.equal(
    probeLine(report({ pages: [page(0)], stopped: "Instagram wants to verify it's you." })),
    "The test stopped — Instagram wants to verify it's you.",
  );
  assert.equal(probeLine(report({ requests: 0 })), 'The test sent no request to Instagram.');
});

const sync = (over: Partial<SyncStatus> = {}): SyncStatus => ({
  enabled: true,
  state: 'idle',
  waitingFor: null,
  mode: null,
  pagesDone: 0,
  itemsSeen: 0,
  added: 0,
  lastPageAt: null,
  fullPassCompletedAt: null,
  lastRunFinishedAt: null,
  error: null,
  ...over,
});
const day = (ms: number) => `day ${ms}`;

test('the sync has a sentence for every state', () => {
  const at = (s: SyncStatus, p: PacerStatus | null = pacer()) => syncLine(s, p, 0, day);
  const progress = { pagesDone: 120, itemsSeen: 6000, added: 34 };
  assert.equal(at(sync({ state: 'running', ...progress })), `Syncing — page 120 · ${n(6000)} posts checked · 34 new`);
  assert.equal(at(sync({ state: 'running' })), 'Syncing — asking Instagram for the first page…');
  assert.equal(at(sync({ state: 'waiting', waitingFor: 'bridge', ...progress })), 'Waiting for Chrome and PostShelf Bridge');
  assert.equal(at(sync({ state: 'waiting', waitingFor: 'paused' })), 'Paused with Instagram');
  const spent = pacer({ background: { usedHour: 300, perHour: 300, usedToday: 300, perDay: 1500, resetAt: 5 * MIN, queued: 1 } });
  assert.equal(at(sync({ state: 'waiting', waitingFor: 'budget' }), spent), 'Waiting on Instagram (budget resets in 0:05)');
  assert.equal(at(sync({ state: 'waiting', waitingFor: 'budget' }), null), 'Waiting on Instagram (the background budget is used up)');

  const done = { fullPassCompletedAt: 1000, lastRunFinishedAt: 1000, mode: 'incremental' as const };
  assert.equal(at(sync(done)), 'First pass done on day 1000');
  assert.equal(at(sync({ ...done, lastRunFinishedAt: 9000 })), 'First pass done on day 1000 · last checked day 9000');
  assert.equal(at(sync({ ...done, enabled: false })), 'First pass done on day 1000');

  assert.equal(at(sync({ enabled: false })), 'Not started yet.');
  assert.equal(
    at(sync({ enabled: false, mode: 'full', pagesDone: 12, itemsSeen: 600, added: 3 })),
    'Stopped at page 12 · 600 posts checked · 3 new. Start goes on from there.',
  );
  assert.equal(at(sync({ error: 'Instagram did not answer the first page.' })), 'Stopped — Instagram did not answer the first page.');
  assert.equal(at(sync()), 'Stopped. Press Sync now to go on.', 'stopped by itself without a reason on record');
});

test('a reason the sync ended early is a note under its sentence, unless the sentence already says it', () => {
  assert.equal(syncNote(sync({ error: 'Stopped answering.' })), null, 'the sentence says it');
  assert.equal(
    syncNote(sync({ error: 'Stopped answering.', fullPassCompletedAt: 1, lastRunFinishedAt: 1 })),
    'Stopped answering.',
  );
  assert.equal(syncNote(sync({ fullPassCompletedAt: 1, lastRunFinishedAt: 1 })), null);
  assert.equal(syncNote(sync({ state: 'running' })), null);
});

type Embed = Extract<Playback, { source: 'embed' }>;
const embed = (reason: Embed['reason'], over: Partial<Embed> = {}): Embed => ({ source: 'embed', reason, message: '', retryAt: null, ...over });

test('under the embed, the player says why it is not playing the post itself, for every reason', () => {
  const at = (p: Embed) => playbackLine(p, 0, (ms) => `T+${ms / MIN}min`);
  assert.equal(at(embed('not_connected')), "PostShelf Bridge isn't connected — this is Instagram's embed, which plays public posts only.");
  assert.equal(at(embed('budget', { retryAt: 83 * MIN })), 'Waiting on Instagram (budget resets in 1:23)');
  assert.equal(at(embed('rate_limited', { retryAt: 5 * MIN })), 'Instagram asked to slow down — trying again at T+5min.');
  assert.equal(at(embed('idle')), 'Waiting on Instagram…');
  assert.equal(
    at(embed('paused', { message: "Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume." })),
    "Instagram paused — Instagram wants to verify it's you. Open Instagram in Chrome, finish the check, then press Resume.",
  );
  assert.equal(
    at(embed('error', { message: 'Instagram did not answer the request. Try again in a minute.' })),
    "Couldn't reach Instagram: Instagram did not answer the request. Try again in a minute.",
  );
});

test('the embed line never runs out of words: no time, or no message, still reads as a sentence', () => {
  const at = (p: Embed) => playbackLine(p, 0, () => 'never');
  assert.equal(at(embed('budget')), "Waiting on Instagram (today's budget is used up)");
  assert.equal(at(embed('rate_limited')), 'Instagram asked to slow down — trying again in a few minutes.');
  assert.equal(at(embed('paused')), 'Instagram paused.');
  assert.equal(at(embed('error')), "Couldn't reach Instagram.");
  const reasons: Embed['reason'][] = ['not_connected', 'paused', 'budget', 'idle', 'rate_limited', 'error'];
  for (const reason of reasons) assert.doesNotMatch(at(embed(reason)), /never|undefined|null|NaN|: $|— $/, reason);
  // The budget countdown follows the browser's clock.
  assert.equal(playbackLine(embed('budget', { retryAt: 2 * HOUR }), HOUR), 'Waiting on Instagram (budget resets in 1:00)');
});

test('the time Instagram is asked again is a time of day', () => {
  const line = playbackLine(embed('rate_limited', { retryAt: Date.UTC(2026, 9, 26, 15, 7) }), 0);
  assert.match(line, /^Instagram asked to slow down — trying again at \S*\d.*\.$/);
  assert.doesNotMatch(line, /NaN|Invalid/);
});
