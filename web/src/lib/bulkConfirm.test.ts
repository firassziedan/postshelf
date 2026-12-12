import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmCopy } from './bulkConfirm.ts';

test('the question names the action and how many posts, with "all" when they were ticked by select all', () => {
  assert.deepEqual(confirmCopy('watched', 41_203, true), {
    question: `Mark all ${(41_203).toLocaleString()} posts as watched?`,
    detail: null,
    confirm: 'Mark watched',
  });
  assert.equal(confirmCopy('watched', 60, false).question, 'Mark 60 posts as watched?');
  assert.equal(confirmCopy('watched', 1, false).question, 'Mark 1 post as watched?');
});

test('marking unwatched says the watched dates go, since they cannot be brought back', () => {
  const copy = confirmCopy('unwatched', 72, false);
  assert.equal(copy.question, 'Mark 72 posts as not watched?');
  assert.equal(copy.detail, 'Their watched dates are cleared.');
  assert.equal(copy.confirm, 'Mark unwatched');
});

test('a bulk download asks to queue the posts', () => {
  const copy = confirmCopy('download', 72_415, true);
  assert.equal(copy.question, `Queue all ${(72_415).toLocaleString()} posts for download?`);
  assert.equal(copy.confirm, 'Download');
  assert.ok(copy.detail);
});

test('trashing a large selection says it can be restored; restoring asks plainly', () => {
  assert.deepEqual(confirmCopy('trash', 120, false), {
    question: 'Move 120 posts to the Trash?',
    detail: 'You can restore them from the Trash.',
    confirm: 'Move to Trash',
  });
  assert.deepEqual(confirmCopy('restore', 1, false), { question: 'Restore 1 post from the Trash?', detail: null, confirm: 'Restore' });
  assert.equal(confirmCopy('trash', 3_000, true).question, `Move all ${(3_000).toLocaleString()} posts to the Trash?`);
});
