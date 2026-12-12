/**
 * The account-safe pace for Instagram requests (spec §8.3). Gaps run from the end of one request to the start of the
 * next, whichever lanes they are in; budgets are rolling windows over the request log. The interactive lane is open
 * for `idleMs` after the user's last activity. A 429 holds every lane for `firstMs`, doubling up to `maxMs`, and
 * `pauseAfter` 429s in a row pause until the user resumes. A background job that fails in a way worth retrying gets
 * `transientRetries` more tries. Settings shows these but does not edit them yet (P8).
 */
export const PACING = {
  interactive: { minGapMs: 3000, maxGapMs: 5000, perDay: 600, idleMs: 120_000 },
  background: { minGapMs: 6000, maxGapMs: 12_000, perHour: 300, perDay: 1500 },
  backoff: { firstMs: 60_000, maxMs: 1_800_000, pauseAfter: 3 },
  transientRetries: 2,
  requestTimeoutMs: 30_000,
} as const;

/** How long the activity log keeps a row. The pacer deletes older ones when it starts. */
export const REQUEST_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
