import type { DownloadsStatus } from '../../../shared/instagram.ts';
import type { DownloadState } from '../../../shared/types.ts';
import { formatBytes } from './importCopy.ts';
import { timeOfDay } from './instagramCopy.ts';

// The words for downloads: the Download button, the queue in Settings, and the progress strip. Kept apart from the
// components so they can be tested. Every state has words: a download never fails silently.

/** How much of a download is done, in whole percents: never 100 until it is done, null while its size is unknown. */
export function downloadPercent(bytes: number, totalBytes: number | null): number | null {
  if (totalBytes === null || totalBytes <= 0) return null;
  return Math.min(99, Math.floor((bytes / totalBytes) * 100));
}

/** What the Download button says for a post in `state`. */
export function downloadLabel(
  state: DownloadState,
  { percent, bytes, error }: { percent: number | null; bytes: number | null; error: string | null },
): string {
  switch (state) {
    case 'none':
      return 'Download';
    case 'queued':
      return 'Queued…';
    case 'downloading':
      return percent === null ? 'Downloading…' : `Downloading ${percent}%`;
    case 'done':
      return bytes === null ? '✓ Downloaded' : `✓ Downloaded · ${formatBytes(bytes)}`;
    case 'failed':
      return `Failed: ${error ?? 'the download did not finish.'}`;
  }
}

/** Waiting on the background lane's budget, and until when (`formatTime` writes a time of day). */
/**
 * Free space on the media disk, and the minimum to keep: in GB of 1,000,000,000 bytes, the unit of the guard and of the
 * Settings field (and of macOS's own free space), so "5 GB" reads the same everywhere.
 */
export const diskSpace = (bytes: number): string => formatBytes(bytes, 1000);

const budgetWait = (retryAt: number | null, formatTime: (ms: number) => string): string =>
  retryAt === null ? "Waiting on Instagram's limit" : `Waiting on Instagram's limit until ${formatTime(retryAt)}`;

/**
 * Why the queue does not go on, as Settings says it; null while nothing holds it. `formatTime` writes a time of day
 * (the viewer's own format by default).
 */
export function blockedMessage(status: DownloadsStatus, formatTime: (ms: number) => string = timeOfDay): string | null {
  switch (status.blocked) {
    case null:
      return null;
    case 'budget':
      return `${budgetWait(status.retryAt, formatTime)}. Downloads that need fresh links from Instagram go on then; posts whose links are still good go on now.`;
    case 'disk_low':
      return status.freeBytes === null
        ? "Downloads wait: the free space of the media folder can't be read."
        : `Downloads wait: ${diskSpace(status.freeBytes)} free is less than the ${diskSpace(status.minFreeBytes)} to keep free. Free some space, or lower the minimum.`;
    case 'paused':
      return 'Downloads that need fresh links from Instagram wait while Instagram is paused. Press Resume in the bar at the top.';
    case 'not_connected':
      return 'Downloads that need fresh links from Instagram wait for PostShelf Bridge. Open Chrome with the extension.';
  }
}

/**
 * What a queued post's download waits for, under its button; null while the queue holds nothing back. (A single
 * Download goes ahead on the background budget, so for it this lasts a moment at most.)
 */
export function queuedNote(status: DownloadsStatus, formatTime: (ms: number) => string = timeOfDay): string | null {
  switch (status.blocked) {
    case null:
      return null;
    case 'budget':
      return budgetWait(status.retryAt, formatTime);
    case 'paused':
      return 'Waiting while Instagram is paused';
    case 'not_connected':
      return 'Waiting for PostShelf Bridge';
    case 'disk_low':
      return 'Waiting for free disk space';
  }
}

/** "120 downloaded (3.2 GB)", or '' before the first download. */
export const downloadedSummary = (done: number, bytes: number): string =>
  done === 0 ? '' : `${done.toLocaleString()} downloaded (${formatBytes(bytes)})`;

/** The queue in one line: what waits, runs, is done and failed, leaving out what is none. */
export function queueLine(status: DownloadsStatus): string {
  const parts = [
    status.queued > 0 ? `${status.queued.toLocaleString()} queued` : '',
    status.downloading > 0 ? `${status.downloading.toLocaleString()} downloading` : '',
    downloadedSummary(status.done, status.doneBytes),
    status.failed > 0 ? `${status.failed.toLocaleString()} failed` : '',
  ].filter((part) => part !== '');
  return parts.length === 0 ? 'Nothing downloaded yet.' : parts.join(' · ');
}
