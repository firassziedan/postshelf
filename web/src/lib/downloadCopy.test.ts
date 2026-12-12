import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DownloadsStatus } from '../../../shared/instagram.ts';
import { blockedMessage, diskSpace, downloadedSummary, downloadLabel, downloadPercent, queuedNote, queueLine } from './downloadCopy.ts';

const GIB = 1024 ** 3;
const GB = 1000 ** 3;
const MIB = 1024 ** 2;
const idle: DownloadsStatus = {
  queued: 0,
  downloading: 0,
  done: 0,
  failed: 0,
  doneBytes: 0,
  freeBytes: 30 * GB,
  minFreeBytes: 5 * GB,
  blocked: null,
  retryAt: null,
  current: [],
};

test('the share of a download that is done: whole percents, never 100 before the end, unknown without a size', () => {
  assert.equal(downloadPercent(450, 1000), 45);
  assert.equal(downloadPercent(0, 1000), 0);
  assert.equal(downloadPercent(999, 1000), 99);
  assert.equal(downloadPercent(1000, 1000), 99, 'done is the state, not the bytes');
  assert.equal(downloadPercent(1500, 1000), 99);
  assert.equal(downloadPercent(10, null), null);
  assert.equal(downloadPercent(10, 0), null);
});

test('the Download button has words for every state', () => {
  const none = { percent: null, bytes: null, error: null };
  assert.equal(downloadLabel('none', none), 'Download');
  assert.equal(downloadLabel('queued', none), 'Queued…');
  assert.equal(downloadLabel('downloading', { ...none, percent: 45 }), 'Downloading 45%');
  assert.equal(downloadLabel('downloading', none), 'Downloading…');
  assert.equal(downloadLabel('done', { ...none, bytes: 12.3 * MIB }), '✓ Downloaded · 12.3 MB');
  assert.equal(downloadLabel('done', none), '✓ Downloaded');
  assert.equal(downloadLabel('failed', { ...none, error: 'Not available on Instagram' }), 'Failed: Not available on Instagram');
  assert.equal(downloadLabel('failed', none), 'Failed: the download did not finish.');
});

test('why the queue waits is a sentence for each reason, and nothing when it does not wait', () => {
  assert.equal(blockedMessage(idle), null);
  assert.equal(
    blockedMessage({ ...idle, blocked: 'disk_low', freeBytes: 4 * GB }),
    'Downloads wait: 4.0 GB free is less than the 5.0 GB to keep free. Free some space, or lower the minimum.',
    'in GB of 1,000,000,000 bytes, as the guard counts them and the setting reads',
  );
  assert.equal(
    blockedMessage({ ...idle, blocked: 'disk_low', freeBytes: null }),
    "Downloads wait: the free space of the media folder can't be read.",
  );
  assert.equal(
    blockedMessage({ ...idle, blocked: 'paused' }),
    'Downloads that need fresh links from Instagram wait while Instagram is paused. Press Resume in the bar at the top.',
  );
  assert.equal(
    blockedMessage({ ...idle, blocked: 'not_connected' }),
    'Downloads that need fresh links from Instagram wait for PostShelf Bridge. Open Chrome with the extension.',
  );
});

test("the queue's line counts what is waiting, running, done and failed", () => {
  assert.equal(queueLine(idle), 'Nothing downloaded yet.');
  assert.equal(
    queueLine({ ...idle, queued: 3, downloading: 2, done: 120, doneBytes: 3.2 * GIB, failed: 1 }),
    '3 queued · 2 downloading · 120 downloaded (3.2 GB) · 1 failed',
  );
  assert.equal(queueLine({ ...idle, done: 1, doneBytes: 300 * 1024 }), '1 downloaded (300 KB)');
});

test('the progress strip adds the downloads only once there are some', () => {
  assert.equal(downloadedSummary(0, 0), '');
  assert.equal(downloadedSummary(120, 3.2 * GIB), '120 downloaded (3.2 GB)');
  assert.equal(downloadedSummary(72_415, 2 * 1024 * GIB), `${(72_415).toLocaleString()} downloaded (2.0 TB)`);
});

test("waiting on Instagram's background limit says until when, in the queue's sentence and under a queued post", () => {
  const at = Date.UTC(2026, 9, 26, 14, 5);
  const time = (ms: number) => `<${ms}>`;
  assert.equal(
    blockedMessage({ ...idle, blocked: 'budget', retryAt: at }, time),
    `Waiting on Instagram's limit until <${at}>. Downloads that need fresh links from Instagram go on then; posts whose links are still good go on now.`,
  );
  assert.equal(
    blockedMessage({ ...idle, blocked: 'budget', retryAt: null }, time),
    "Waiting on Instagram's limit. Downloads that need fresh links from Instagram go on then; posts whose links are still good go on now.",
  );
  assert.equal(queuedNote({ ...idle, blocked: 'budget', retryAt: at }, time), `Waiting on Instagram's limit until <${at}>`);
  assert.equal(queuedNote({ ...idle, blocked: 'budget', retryAt: null }, time), "Waiting on Instagram's limit");
  assert.equal(queuedNote({ ...idle, blocked: 'paused' }, time), 'Waiting while Instagram is paused');
  assert.equal(queuedNote({ ...idle, blocked: 'not_connected' }, time), 'Waiting for PostShelf Bridge');
  assert.equal(queuedNote({ ...idle, blocked: 'disk_low' }, time), 'Waiting for free disk space');
  assert.equal(queuedNote(idle, time), null);
});

test('free space is written in GB of 1,000,000,000 bytes, as the disk guard and macOS count it', () => {
  assert.equal(diskSpace(5 * GB), '5.0 GB');
  assert.equal(diskSpace(5 * GIB), '5.4 GB');
  assert.equal(diskSpace(250 * GB), '250 GB');
  assert.equal(diskSpace(1_500_000), '1.5 MB');
  assert.equal(diskSpace(999), '999 B');
});
