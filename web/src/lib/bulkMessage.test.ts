import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadMessage, trashMessage, updatedMessage } from './bulkMessage.ts';

test('the toast after a bulk action says how many posts changed', () => {
  assert.equal(updatedMessage(619), 'Updated 619 posts');
  assert.equal(updatedMessage(3), 'Updated 3 posts');
  assert.equal(updatedMessage(2), 'Updated 2 posts');
});

test('one post and none read right', () => {
  assert.equal(updatedMessage(1), 'Updated 1 post');
  assert.equal(updatedMessage(0), 'Updated 0 posts');
});

test('big numbers are grouped the way the rest of the page shows them', () => {
  assert.equal(updatedMessage(72_415), `Updated ${(72_415).toLocaleString()} posts`);
});

test('the toast after a bulk download says how many posts were queued, and how many were already there', () => {
  assert.equal(downloadMessage({ queued: 120, skipped: 5 }), 'Queued 120 posts for download · 5 already downloaded or queued');
  assert.equal(downloadMessage({ queued: 1, skipped: 0 }), 'Queued 1 post for download');
  assert.equal(downloadMessage({ queued: 3, skipped: 1 }), 'Queued 3 posts for download · 1 already downloaded or queued');
  assert.equal(downloadMessage({ queued: 0, skipped: 4 }), 'Nothing new to download · 4 already downloaded or queued');
  assert.equal(downloadMessage({ queued: 0, skipped: 0 }), 'Nothing to download');
  assert.equal(
    downloadMessage({ queued: 72_415, skipped: 1_204 }),
    `Queued ${(72_415).toLocaleString()} posts for download · ${(1_204).toLocaleString()} already downloaded or queued`,
  );
});

test('the toast after trashing or restoring says where the posts went', () => {
  assert.equal(trashMessage(1, true), 'Moved 1 post to the Trash');
  assert.equal(trashMessage(2_500, true), `Moved ${(2_500).toLocaleString()} posts to the Trash`);
  assert.equal(trashMessage(3, false), 'Restored 3 posts from the Trash');
});
