import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportPreview, ImportResult } from '../../../shared/types.ts';
import { createImportFlow, importFlow } from './importFlow.ts';
import { forgetImport } from './useImportActions.ts';

const preview: ImportPreview = {
  importId: 5,
  filenames: ['saved_posts.json'],
  itemsInFile: 10,
  unreadable: 0,
  duplicatesInFile: 0,
  newCount: 2,
  alreadyPresent: 8,
  toMarkRemoved: 0,
  toRestore: 0,
  savedDatesToFix: 0,
  newestSavedAt: 1_760_000_000,
  overlapRatio: 1,
  removalSkippedReason: null,
};
const result: ImportResult = { ...preview, added: 2, markedRemoved: 0, restored: 0, savedDatesFixed: 0, backupPath: '/data/backups/x.db', committedAt: 1 };

/** A flow brought to the preview step, the way the page does it. */
function previewing() {
  const flow = createImportFlow();
  flow.dispatch({ type: 'uploading', names: ['saved_posts.json'], total: 1_000 });
  flow.dispatch({ type: 'previewed', preview });
  return flow;
}

test('a file goes from choosing to uploading to a preview to a committed result', () => {
  const flow = createImportFlow();
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: null });

  assert.ok(flow.dispatch({ type: 'reading', name: 'export.zip' }));
  assert.deepEqual(flow.getSnapshot(), { step: 'reading', name: 'export.zip' });
  assert.ok(flow.dispatch({ type: 'uploading', names: ['saved_posts.json'], total: 1_000 }));
  assert.ok(flow.dispatch({ type: 'progress', sent: 400, total: 1_050 }));
  assert.deepEqual(flow.getSnapshot(), { step: 'uploading', names: ['saved_posts.json'], sent: 400, total: 1_050 });

  assert.ok(flow.dispatch({ type: 'previewed', preview }));
  assert.deepEqual(flow.getSnapshot(), { step: 'preview', preview, busy: null, error: null });
  assert.ok(flow.dispatch({ type: 'committing' }));
  assert.equal((flow.getSnapshot() as { busy: string }).busy, 'committing');
  assert.ok(flow.dispatch({ type: 'committed', result }));
  assert.deepEqual(flow.getSnapshot(), { step: 'done', result });
  assert.ok(flow.dispatch({ type: 'restart' }));
  assert.equal(flow.getSnapshot().step, 'choose');
});

test('several zips are read one after the other, the page naming the one being read', () => {
  const flow = createImportFlow();
  flow.dispatch({ type: 'reading', name: 'part-1.zip' });
  assert.ok(flow.dispatch({ type: 'reading', name: 'part-2.zip' }));
  assert.deepEqual(flow.getSnapshot(), { step: 'reading', name: 'part-2.zip' });
});

test('a second commit while one is running is refused, so an import can never run twice', () => {
  const flow = previewing();
  assert.equal(flow.dispatch({ type: 'committing' }), true);
  assert.equal(flow.dispatch({ type: 'committing' }), false);
  assert.equal(flow.dispatch({ type: 'discarding' }), false, 'and the preview cannot be discarded under it');
  assert.equal((flow.getSnapshot() as { busy: string }).busy, 'committing');
});

test('only the right step accepts an action', () => {
  const flow = createImportFlow();
  assert.equal(flow.dispatch({ type: 'progress', sent: 1, total: 2 }), false, 'progress with no upload');
  assert.equal(flow.dispatch({ type: 'previewed', preview }), false, 'a preview nobody asked for');
  assert.equal(flow.dispatch({ type: 'committing' }), false, 'a commit with nothing to commit');
  assert.equal(flow.dispatch({ type: 'committed', result }), false);
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: null });
});

test('a file that is refused leaves the choosing step with the message, and nothing else', () => {
  const flow = createImportFlow();
  flow.dispatch({ type: 'uploading', names: ['x.json'], total: 10 });
  flow.dispatch({ type: 'failed', message: 'This does not look like an Instagram saved_posts export' });
  assert.deepEqual(flow.getSnapshot(), {
    step: 'choose',
    error: 'This does not look like an Instagram saved_posts export',
    notice: null,
  });
  flow.dispatch({ type: 'dismissError' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: null });
});

test('a file refused before any upload (wrong kind, unreadable ZIP) shows its message too', () => {
  const flow = createImportFlow();
  flow.dispatch({ type: 'failed', message: 'Choose saved_posts.json or the export ZIP' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: 'Choose saved_posts.json or the export ZIP', notice: null });
  flow.dispatch({ type: 'reading', name: 'a.zip' });
  flow.dispatch({ type: 'failed', message: 'No saved_posts.json found in this ZIP' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: 'No saved_posts.json found in this ZIP', notice: null });
});

test('starting again clears an earlier error', () => {
  const flow = createImportFlow();
  flow.dispatch({ type: 'failed', message: 'nope' });
  flow.dispatch({ type: 'uploading', names: ['a.json'], total: 1 });
  flow.dispatch({ type: 'previewed', preview });
  assert.deepEqual(flow.getSnapshot(), { step: 'preview', preview, busy: null, error: null });
});

test('a commit that fails keeps the preview, shows why and allows another try', () => {
  const flow = previewing();
  flow.dispatch({ type: 'committing' });
  flow.dispatch({ type: 'failed', message: 'Internal server error' });
  assert.deepEqual(flow.getSnapshot(), { step: 'preview', preview, busy: null, error: 'Internal server error' });
  assert.equal(flow.dispatch({ type: 'committing' }), true);
  assert.equal((flow.getSnapshot() as { error: string | null }).error, null, 'the old error goes while it runs again');
});

test('a preview the server no longer holds ends the flow with its message', () => {
  const flow = previewing();
  flow.dispatch({ type: 'committing' });
  flow.dispatch({ type: 'stale', message: 'Import 5 is not staged' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: 'Import 5 is not staged', notice: null });
});

test('discarding returns to choosing with a note that nothing changed; a failed discard keeps the preview', () => {
  const flow = previewing();
  flow.dispatch({ type: 'discarding' });
  flow.dispatch({ type: 'failed', message: 'Cannot reach the dashboard server. Is it running?' });
  assert.equal(flow.getSnapshot().step, 'preview');
  flow.dispatch({ type: 'discarding' });
  flow.dispatch({ type: 'discarded' });
  const state = flow.getSnapshot();
  assert.equal(state.step, 'choose');
  assert.match((state as { notice: string }).notice, /library was not changed/);
});

test('cancelling an upload goes back to choosing without an error', () => {
  const flow = createImportFlow();
  flow.dispatch({ type: 'uploading', names: ['a.json'], total: 5 });
  flow.dispatch({ type: 'cancelled' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: 'Upload cancelled.' });
});

test('leaving the page forgets a result and old messages, but not work in progress', () => {
  const flow = previewing();
  flow.dispatch({ type: 'left' });
  assert.equal(flow.getSnapshot().step, 'preview', 'a pending preview is still there when the page is opened again');

  flow.dispatch({ type: 'committing' });
  flow.dispatch({ type: 'left' });
  assert.equal((flow.getSnapshot() as { busy: string }).busy, 'committing', 'and so is a commit under way');
  flow.dispatch({ type: 'committed', result });
  flow.dispatch({ type: 'left' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: null }, 'the summary is read once');

  flow.dispatch({ type: 'failed', message: 'old news' });
  flow.dispatch({ type: 'left' });
  assert.deepEqual(flow.getSnapshot(), { step: 'choose', error: null, notice: null });

  flow.dispatch({ type: 'uploading', names: ['a.json'], total: 5 });
  flow.dispatch({ type: 'left' });
  assert.equal(flow.getSnapshot().step, 'uploading');
});

test('the dashboard locking forgets the job, with nothing said about it, whatever step it was at', () => {
  const choose = { step: 'choose', error: null, notice: null };
  const steps = [
    () => {
      const flow = createImportFlow();
      flow.dispatch({ type: 'reading', name: 'export.zip' });
      return flow;
    },
    () => {
      const flow = createImportFlow();
      flow.dispatch({ type: 'uploading', names: ['saved_posts.json'], total: 1_000 });
      return flow;
    },
    previewing,
    () => {
      const flow = previewing();
      flow.dispatch({ type: 'committing' });
      return flow;
    },
    () => {
      const flow = previewing();
      flow.dispatch({ type: 'committing' });
      flow.dispatch({ type: 'committed', result });
      return flow;
    },
    () => {
      const flow = createImportFlow();
      flow.dispatch({ type: 'failed', message: 'The dashboard is locked.' });
      return flow;
    },
  ];
  for (const at of steps) {
    const flow = at();
    assert.ok(flow.dispatch({ type: 'locked' }));
    assert.deepEqual(flow.getSnapshot(), choose);
  }

  // What was under way answers into a flow that has no use for it.
  const flow = previewing();
  flow.dispatch({ type: 'committing' });
  flow.dispatch({ type: 'locked' });
  assert.equal(flow.dispatch({ type: 'committed', result }), false);
  assert.equal(flow.dispatch({ type: 'previewed', preview }), false);
  assert.equal(flow.dispatch({ type: 'cancelled' }), false);
  assert.equal(flow.dispatch({ type: 'locked' }), false, 'locked again: nothing to forget');
  assert.deepEqual(flow.getSnapshot(), choose);
});

test("the purge forgets the app's own import job (forgetImport, which the page's lock calls)", () => {
  importFlow.dispatch({ type: 'uploading', names: ['saved_posts.json'], total: 1_000 });
  importFlow.dispatch({ type: 'previewed', preview });
  forgetImport();
  assert.deepEqual(importFlow.getSnapshot(), { step: 'choose', error: null, notice: null });
});

test('subscribers hear about each change and about nothing else', () => {
  const flow = createImportFlow();
  let heard = 0;
  const stop = flow.subscribe(() => heard++);
  flow.dispatch({ type: 'uploading', names: ['a.json'], total: 5 });
  flow.dispatch({ type: 'committing' }); // refused: not a preview
  flow.dispatch({ type: 'progress', sent: 1, total: 5 });
  assert.equal(heard, 2);
  stop();
  flow.dispatch({ type: 'progress', sent: 2, total: 5 });
  assert.equal(heard, 2);
});

test('the snapshot is the same object until something changes (what useSyncExternalStore needs)', () => {
  const flow = createImportFlow();
  const before = flow.getSnapshot();
  flow.dispatch({ type: 'left' });
  assert.equal(flow.getSnapshot(), before);
  flow.dispatch({ type: 'dismissError' });
  assert.equal(flow.getSnapshot(), before);
});
