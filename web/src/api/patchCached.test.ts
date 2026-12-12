import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { PostDetail } from '../../../shared/types.ts';
import { postOptions, postsWindowOptions } from './hooks.ts';
import type { PostsPage } from './hooks.ts';
import { patchCached, patchCachedMany } from './optimistic.ts';
import { card, detailOf, fakeServer, flush, resetHarness, setup } from './testHarness.ts';

// A user's edit goes through the same one-pass write as a `cards` event (see optimistic.ts): only the cached copies
// that hold the post are written, and a window marked out of date stays marked.

afterEach(resetHarness);

const otherList = postsWindowOptions({ ...DEFAULT_QUERY, view: 'all' }, 0);
const shownList = postsWindowOptions(DEFAULT_QUERY, 0);

test('a watched edit keeps the out-of-date mark of every cached window, the one holding the post and the others', async () => {
  const server = fakeServer();
  const { qc, hooks, cards } = setup([card(1), card(2)]);
  qc.setQueryData(otherList.queryKey, { total: 1, offset: 0, items: [card(3)] } satisfies PostsPage);
  // The query on screen changed and back: every cached window is out of date, to be fetched again when shown.
  await qc.invalidateQueries({ queryKey: ['postCards'], refetchType: 'none' });

  const edit = hooks.update.mutateAsync({ postId: 1, watched: true });
  await flush();
  assert.equal(cards()[0].watched, true, 'shown at once');
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_000 }));
  await edit;
  await flush();

  assert.equal(qc.getQueryState(shownList.queryKey)?.isInvalidated, true, 'the window holding the post');
  assert.equal(qc.getQueryState(otherList.queryKey)?.isInvalidated, true, 'the window of another list');
  assert.deepEqual(server.log().filter((l) => l.startsWith('GET /api/posts')), [], 'and no list was fetched');
});

test('an edit of one post leaves a window without it untouched: same data, same time', () => {
  const { qc } = setup([card(1)]);
  const page = { total: 1, offset: 0, items: [card(3)] } satisfies PostsPage;
  qc.setQueryData(otherList.queryKey, page, { updatedAt: 1 });
  patchCached(qc, 1, () => ({ watched: true }));
  assert.equal(qc.getQueryData(otherList.queryKey), page);
  assert.equal(qc.getQueryState(otherList.queryKey)?.dataUpdatedAt, 1);
});

test('the change is worked out from each cached copy, and detail-only fields land on the detail alone', () => {
  const { qc, cards, detail } = setup([card(1), card(2)]);
  qc.setQueryData(otherList.queryKey, { total: 1, offset: 0, items: [card(1, { captionPreview: 'older' })] } satisfies PostsPage);
  patchCached(qc, 1, (post) => ({ captionPreview: `${post.captionPreview}!` }), { note: 'seen' });

  assert.equal(cards()[0].captionPreview, 'caption 1!');
  assert.equal(qc.getQueryData<PostsPage>(otherList.queryKey)?.items[0].captionPreview, 'older!');
  assert.equal('note' in cards()[0], false, 'a card has no note');
  assert.equal(detail('sc1')?.captionPreview, 'caption 1!');
  assert.equal(detail('sc1')?.note, 'seen');
  assert.equal(detail('sc2')?.note, '', 'the other post is untouched');
});

test('several posts are patched in one pass, each copy once, and an empty set of edits writes nothing', () => {
  const { qc, cards, detail } = setup([card(1), card(2), card(3)]);
  const before = qc.getQueryData<PostsPage>(shownList.queryKey);
  patchCachedMany(qc, new Map());
  assert.equal(qc.getQueryData(shownList.queryKey), before);

  let calls = 0;
  const change = () => {
    calls++;
    return { watched: true };
  };
  patchCachedMany(qc, new Map([[1, { change }], [3, { change, detailOnly: { note: 'n' } satisfies Partial<PostDetail> }]]));
  assert.deepEqual(cards().map((c) => c.watched), [true, false, true]);
  assert.equal(calls, 4, 'once per card and once per detail of the two posts');
  assert.equal(detail('sc3')?.note, 'n');
  assert.equal(detail('sc1')?.note, '');
  assert.equal(qc.getQueryData<PostDetail>(postOptions('sc2').queryKey)?.watched, false);
});
