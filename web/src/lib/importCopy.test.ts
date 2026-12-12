import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportPreview, ImportResult } from '../../../shared/types.ts';
import {
  backupNote,
  figureText,
  formatBytes,
  importStatus,
  percentOf,
  previewFigures,
  removalNote,
  removalWarning,
  resultFigures,
  statusLabel,
} from './importCopy.ts';

const preview = (over: Partial<ImportPreview> = {}): ImportPreview => ({
  importId: 7,
  filenames: ['saved_posts.json'],
  itemsInFile: 72_415,
  unreadable: 0,
  duplicatesInFile: 0,
  newCount: 0,
  alreadyPresent: 72_415,
  toMarkRemoved: 0,
  toRestore: 0,
  savedDatesToFix: 0,
  newestSavedAt: 1_760_000_000,
  overlapRatio: 1,
  removalSkippedReason: null,
  ...over,
});

const n = (value: number) => value.toLocaleString();

test('the figures of a re-import of the same file read 0 new and everything already there', () => {
  const figures = previewFigures(preview());
  assert.equal(figureText(figures.newPosts), '0 new posts');
  assert.equal(figureText(figures.alreadyPresent), `${n(72_415)} already in your library`);
  assert.equal(figureText(figures.markedRemoved), '0 will be marked "Removed from Instagram"');
  assert.equal(figures.restored, null, 'nothing to restore is not worth a line');
  assert.equal(figures.savedDates, null, 'no dates to fix is not worth a line');
  assert.equal(figures.unreadable, null);
  assert.equal(figures.duplicates, null);
});

test('the figures of an import with news name each number in plain words', () => {
  const figures = previewFigures(
    preview({ newCount: 1_204, alreadyPresent: 71_170, toMarkRemoved: 41, toRestore: 3, unreadable: 1, duplicatesInFile: 2 }),
  );
  assert.equal(figureText(figures.newPosts), `${n(1_204)} new posts`);
  assert.equal(figureText(figures.alreadyPresent), `${n(71_170)} already in your library`);
  assert.equal(figureText(figures.markedRemoved), '41 will be marked "Removed from Instagram"');
  assert.equal(figureText(figures.restored!), '3 will be restored');
  assert.equal(figureText(figures.unreadable!), "1 item couldn't be read");
  assert.equal(figureText(figures.duplicates!), '2 repeated items in the file were counted once');
  assert.deepEqual(figures.newPosts, { amount: n(1_204), label: 'new posts' }, 'the number is separate, to be set large');
});

test('one of something is singular', () => {
  const figures = previewFigures(preview({ newCount: 1, unreadable: 1, duplicatesInFile: 1, toRestore: 1 }));
  assert.equal(figureText(figures.newPosts), '1 new post');
  assert.equal(figureText(figures.unreadable!), "1 item couldn't be read");
  assert.equal(figureText(figures.duplicates!), '1 repeated item in the file was counted once');
  assert.equal(figureText(figures.restored!), '1 will be restored');
  assert.equal(figureText(previewFigures(preview({ unreadable: 3 })).unreadable!), "3 items couldn't be read");
});

test('what a committed import did is told in the same plain words', () => {
  const result = { ...preview(), added: 1_204, markedRemoved: 41, restored: 1, savedDatesFixed: 0, backupPath: '/x', committedAt: 1 } satisfies ImportResult;
  const figures = resultFigures(result);
  assert.equal(figureText(figures.added), `${n(1_204)} new posts added`);
  assert.equal(figureText(figures.markedRemoved), '41 marked "Removed from Instagram"');
  assert.equal(figureText(figures.restored), '1 restored');
  assert.equal(figureText(resultFigures({ ...result, added: 1 }).added), '1 new post added');
});

test('the result says where the backup is, or that a commit which changed nothing needed none', () => {
  const result = { ...preview(), added: 2, markedRemoved: 0, restored: 0, savedDatesFixed: 0, backupPath: '/data/backups/x.db', committedAt: 1 } satisfies ImportResult;
  assert.equal(backupNote(result), 'Your library was backed up just before this import:');
  assert.equal(backupNote({ ...result, added: 0, backupPath: null }), 'Nothing in your library changed, so no backup was needed.');
});

test('a first import and a partial file each say why nothing will be marked removed', () => {
  assert.equal(removalNote(preview()), null);
  assert.match(removalNote(preview({ removalSkippedReason: 'first_import', overlapRatio: null }))!, /first import/);
  const partial = removalNote(preview({ removalSkippedReason: 'low_overlap', overlapRatio: 0.23 }))!;
  assert.match(partial, /looks partial, so nothing will be marked "Removed from Instagram"/);
  assert.match(partial, /23%/, 'and how much of the library the file covers');
});

test('a partial file with no overlap figure still explains itself', () => {
  assert.match(removalNote(preview({ removalSkippedReason: 'low_overlap', overlapRatio: null }))!, /looks partial/);
});

test('removals up to 5% of the library need no warning, more than that does', () => {
  assert.equal(removalWarning(0, 72_415), null);
  assert.equal(removalWarning(3_620, 72_415), null, '3,620 is under 5% of 72,415 (3,620.75)');
  assert.match(removalWarning(3_621, 72_415)!, /^This import will mark/);
  assert.equal(removalWarning(5, 100), null, 'exactly 5% is not more than 5%');
  assert.notEqual(removalWarning(6, 100), null);
});

test('the warning says how many posts, what share of the library, and what to do', () => {
  assert.equal(
    removalWarning(7_241, 72_415),
    `This import will mark ${n(7_241)} posts (10% of your library) as Removed from Instagram. ` +
      'If this file is partial or older than your library, Discard instead.',
  );
  assert.match(removalWarning(1, 10)!, /mark 1 post \(10% of your library\)/);
});

test('while the library size is not known any removal is warned about, without a share', () => {
  const warning = removalWarning(2, undefined)!;
  assert.match(warning, /mark 2 posts as Removed from Instagram/);
  assert.doesNotMatch(warning, /%/);
  assert.equal(removalWarning(0, undefined), null);
});

test('percentages keep a decimal only where a small share needs it', () => {
  assert.equal(percentOf(1, 2), '50%');
  assert.equal(percentOf(0, 10), '0%');
  assert.equal(percentOf(1, 1_000), '<1%');
  assert.equal(percentOf(52, 1_000), '5.2%');
  assert.equal(percentOf(50, 1_000), '5%');
  assert.equal(percentOf(999, 10_000), '10%', '9.99 rounds up to a whole 10, not "10.0"');
  assert.equal(percentOf(9, 100), '9%');
  assert.equal(percentOf(72_415, 72_415), '100%');
});

test('file sizes are in the units a download dialog uses', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1_536), '1.5 KB');
  assert.equal(formatBytes(241_171_242), '230 MB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GB');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(5 * 1000 ** 3, 1000), '5.0 GB', 'or in units of 1000, as disks are measured');
  assert.equal(formatBytes(1_500, 1000), '1.5 KB');
  assert.equal(formatBytes(1_000, 1000), '1.0 KB');
  assert.equal(formatBytes(999, 1000), '999 B');
});

test('every import status has a label for the history table', () => {
  assert.equal(statusLabel('committed'), 'Imported');
  assert.equal(statusLabel('staged'), 'Not imported yet');
  assert.equal(statusLabel('discarded'), 'Discarded');
  assert.equal(statusLabel('staging'), 'Being read');
});

test('a staging import is stuck only after five minutes', () => {
  assert.equal(importStatus({ id: 1, status: 'staging', startedAt: 0 }, 299, null).discardable, false);
  assert.deepEqual(importStatus({ id: 1, status: 'staging', startedAt: 0 }, 301, null), { label: 'Stuck while reading', discardable: true });
  // Reading a big export, or a slow disk, can take minutes: until five have passed it may be a live import.
  assert.deepEqual(importStatus({ id: 4, status: 'staging', startedAt: 0 }, 300, null), { label: 'Being read', discardable: false });
  assert.deepEqual(importStatus({ id: 4, status: 'staging', startedAt: 0 }, 121, null), { label: 'Being read', discardable: false });
});

test('a preview nobody decided can be discarded from the history, unless it is the one on screen', () => {
  const staged = { id: 8, status: 'staged' as const, startedAt: 1 };
  assert.deepEqual(importStatus(staged, 1_000_000, null), { label: 'Not imported yet', discardable: true });
  assert.deepEqual(importStatus(staged, 1_000_000, 8), { label: 'Not imported yet', discardable: false });
  assert.deepEqual(importStatus(staged, 1_000_000, 9), { label: 'Not imported yet', discardable: true });
});

test('imports that are over offer nothing to discard', () => {
  for (const [status, label] of [['committed', 'Imported'], ['discarded', 'Discarded']] as const)
    assert.deepEqual(importStatus({ id: 1, status, startedAt: 1 }, 1_000_000, null), { label, discardable: false });
});

test('posts whose saved date comes from the file are counted in the preview and the result', () => {
  assert.equal(figureText(previewFigures(preview({ savedDatesToFix: 1_200 })).savedDates!), `${(1_200).toLocaleString()} will get the saved date from the file`);
  const result = { ...preview(), added: 0, markedRemoved: 0, restored: 0, savedDatesFixed: 3, backupPath: '/x', committedAt: 1 } satisfies ImportResult;
  assert.equal(figureText(resultFigures(result).savedDates!), '3 given the saved date from the file');
  assert.equal(resultFigures({ ...result, savedDatesFixed: 0 }).savedDates, null);
});
