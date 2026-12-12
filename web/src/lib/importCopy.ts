import type { ImportPreview, ImportResult, ImportSummary } from '../../../shared/types.ts';

// The words of the import page: numbers and sentences, kept apart from the components so they can be tested.

const count = (value: number) => value.toLocaleString();
const posts = (value: number) => (value === 1 ? 'post' : 'posts');
const items = (value: number) => (value === 1 ? 'item' : 'items');

/** More removals than this share of the library earns the loud warning. */
const WARN_REMOVED_SHARE = 0.05;

/**
 * `part` as a share of `whole`, in as few characters as stay honest: a whole percent from 10% up, one
 * decimal below that, "<1%" for a sliver.
 */
export function percentOf(part: number, whole: number): string {
  const percent = (part / whole) * 100;
  const tenths = Math.round(percent * 10) / 10;
  if (tenths >= 10) return `${Math.round(percent)}%`;
  if (tenths >= 1) return `${tenths}%`;
  return percent > 0 ? '<1%' : '0%';
}

/** A number and what it counts: the number is set large, the label beside it. Read together they are a sentence. */
export type Figure = { amount: string; label: string };

export const figureText = (figure: Figure): string => `${figure.amount} ${figure.label}`;

/** The figures of a preview, or null for those not worth showing when they are zero. */
export function previewFigures(p: ImportPreview) {
  const figure = (amount: number, label: string): Figure => ({ amount: count(amount), label });
  return {
    newPosts: figure(p.newCount, `new ${posts(p.newCount)}`),
    alreadyPresent: figure(p.alreadyPresent, 'already in your library'),
    markedRemoved: figure(p.toMarkRemoved, 'will be marked "Removed from Instagram"'),
    restored: p.toRestore > 0 ? figure(p.toRestore, 'will be restored') : null,
    savedDates: p.savedDatesToFix > 0 ? figure(p.savedDatesToFix, 'will get the saved date from the file') : null,
    unreadable: p.unreadable > 0 ? figure(p.unreadable, `${items(p.unreadable)} couldn't be read`) : null,
    duplicates:
      p.duplicatesInFile > 0
        ? figure(p.duplicatesInFile, `repeated ${items(p.duplicatesInFile)} in the file ${p.duplicatesInFile === 1 ? 'was' : 'were'} counted once`)
        : null,
  };
}

/** What a committed import did. */
export function resultFigures(r: ImportResult) {
  const figure = (amount: number, label: string): Figure => ({ amount: count(amount), label });
  return {
    added: figure(r.added, `new ${posts(r.added)} added`),
    markedRemoved: figure(r.markedRemoved, 'marked "Removed from Instagram"'),
    restored: figure(r.restored, 'restored'),
    savedDates: r.savedDatesFixed > 0 ? figure(r.savedDatesFixed, 'given the saved date from the file') : null,
  };
}

/** The sentence before the backup's path, or, for a commit that changed nothing and took no backup, all there is to say. */
export const backupNote = (r: ImportResult): string =>
  r.backupPath === null
    ? 'Nothing in your library changed, so no backup was needed.'
    : 'Your library was backed up just before this import:';

/** Why a preview marks nothing as removed, when the server held that back; null when it did not. */
export function removalNote(p: ImportPreview): string | null {
  if (p.removalSkippedReason === 'first_import')
    return 'This is your first import, so there is nothing to compare it with: nothing will be marked "Removed from Instagram".';
  if (p.removalSkippedReason === 'low_overlap') {
    const covers = p.overlapRatio === null ? '' : ` It holds only ${percentOf(p.overlapRatio, 1)} of the posts you saved up to its newest one.`;
    return `This file looks partial, so nothing will be marked "Removed from Instagram".${covers}`;
  }
  return null;
}

/**
 * The warning for an import that would mark a large part of the library as removed, or null when it
 * marks none or only a few. With the library's size not yet known, any removal is warned about.
 */
export function removalWarning(toMarkRemoved: number, libraryTotal: number | undefined): string | null {
  if (toMarkRemoved <= 0) return null;
  const known = libraryTotal !== undefined && libraryTotal > 0;
  if (known && toMarkRemoved <= libraryTotal * WARN_REMOVED_SHARE) return null;
  const share = known ? ` (${percentOf(toMarkRemoved, libraryTotal)} of your library)` : '';
  return (
    `This import will mark ${count(toMarkRemoved)} ${posts(toMarkRemoved)}${share} as Removed from Instagram. ` +
    'If this file is partial or older than your library, Discard instead.'
  );
}

/**
 * A size in the units a download dialog uses (1 KB = 1024 bytes), or with `base` 1000 in the units disks are measured
 * in (1 GB = 1,000,000,000 bytes, as macOS shows free space).
 */
export function formatBytes(bytes: number, base: 1000 | 1024 = 1024): string {
  if (bytes < base) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= base;
    unit += 1;
  } while (value >= base && unit < units.length - 1);
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const STATUS_LABELS: Record<ImportSummary['status'], string> = {
  committed: 'Imported',
  staged: 'Not imported yet',
  discarded: 'Discarded',
  staging: 'Being read',
};

/** The history table's word for where an import ended up. */
export const statusLabel = (status: ImportSummary['status']): string => STATUS_LABELS[status];

/**
 * An import still being read after this long was left by a process that died (the dev server restarted
 * mid-upload, say). A large export takes about a minute to read, a slow disk or a busy machine several, so
 * a younger one may be alive.
 */
const STUCK_AFTER_SECONDS = 5 * 60;

/**
 * The history row's status word, and whether the row can be discarded from the table: a preview nobody
 * decided on (other than the one whose card is on screen, `pendingId`), and an import stuck while being read.
 */
export function importStatus(
  row: Pick<ImportSummary, 'id' | 'status' | 'startedAt'>,
  nowSeconds: number,
  pendingId: number | null,
): { label: string; discardable: boolean } {
  if (row.status === 'staging' && nowSeconds - row.startedAt > STUCK_AFTER_SECONDS)
    return { label: 'Stuck while reading', discardable: true };
  return { label: statusLabel(row.status), discardable: row.status === 'staged' && row.id !== pendingId };
}

/** A moment from the server (unix seconds) the way the viewer reads dates; "" for none. */
export function whenLabel(seconds: number | null): string {
  if (seconds === null) return '';
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
