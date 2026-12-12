import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryObserver } from '@tanstack/react-query';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { countsOptions, postOptions, postsWindowOptions } from './hooks.ts';
import { card, detailOf, failure, fakeServer, flush, resetHarness, setup } from './testHarness.ts';

// The real hooks, a real QueryClient and a fake server behind `fetch` (testHarness.ts).

afterEach(resetHarness);

test('two overlapping watched toggles that both fail are both undone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1), card(2)]);
  const first = assert.rejects(hooks.update.mutateAsync({ postId: 1, watched: true }), { status: 500 });
  const second = assert.rejects(hooks.update.mutateAsync({ postId: 2, watched: true }), { status: 500 });
  await flush();
  assert.deepEqual(cards().map((c) => c.watched), [true, true], 'shown at once');

  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  server.waiting('PATCH', '/api/posts/2').respond(500, failure);
  await Promise.all([first, second]);
  assert.deepEqual(cards().map((c) => c.watched), [false, false]);
  assert.deepEqual([detail('sc1')?.watched, detail('sc2')?.watched], [false, false]);
});

test('when one of two overlapping watched toggles fails, only that one is undone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1), card(2)]);
  const first = assert.rejects(hooks.update.mutateAsync({ postId: 1, watched: true }), { status: 500 });
  const second = hooks.update.mutateAsync({ postId: 2, watched: true });
  await flush();

  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  server.waiting('PATCH', '/api/posts/2').respond(200, detailOf(card(2, { watched: true }), { watchedAt: 1_800_000_000 }));
  await Promise.all([first, second]);
  assert.deepEqual(cards().map((c) => c.watched), [false, true]);
  assert.deepEqual([detail('sc1')?.watched, detail('sc1')?.watchedAt], [false, null]);
  assert.deepEqual([detail('sc2')?.watched, detail('sc2')?.watchedAt], [true, 1_800_000_000]);

  // The other way round: the first succeeds, the second fails.
  const third = hooks.update.mutateAsync({ postId: 1, watched: true });
  const fourth = assert.rejects(hooks.update.mutateAsync({ postId: 2, watched: false }), { status: 500 });
  await flush();
  assert.deepEqual(cards().map((c) => c.watched), [true, false], 'shown at once');
  server.waiting('PATCH', '/api/posts/2').respond(500, failure);
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_001 }));
  await Promise.all([third, fourth]);
  assert.deepEqual(cards().map((c) => c.watched), [true, true]);
});

test('a failed note edit puts back the note and the note flag, and leaves the watched flag alone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1, { hasNote: true }), card(2)], [{ note: 'old note' }, {}]);
  const edits = [
    assert.rejects(hooks.update.mutateAsync({ postId: 1, note: '' }), { status: 500 }),
    assert.rejects(hooks.update.mutateAsync({ postId: 2, note: 'new note' }), { status: 500 }),
    hooks.update.mutateAsync({ postId: 2, watched: true }),
  ];
  await flush();
  assert.deepEqual(cards().map((c) => [c.hasNote, c.watched]), [[false, false], [true, true]]);
  assert.deepEqual([detail('sc1')?.note, detail('sc2')?.note], ['', 'new note']);

  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  server.waiting('PATCH', '/api/posts/2').respond(500, failure);
  server.waiting('PATCH', '/api/posts/2').respond(200, detailOf(card(2, { watched: true }), { watchedAt: 1_800_000_000 }));
  await Promise.all(edits);
  assert.deepEqual(cards().map((c) => [c.hasNote, c.watched]), [[true, false], [false, true]]);
  assert.deepEqual([detail('sc1')?.note, detail('sc2')?.note], ['old note', '']);
  assert.equal(detail('sc2')?.watchedAt, 1_800_000_000);
});

test('overlapping label toggles: only the toggle that failed is undone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1, { labelIds: [5] }), card(2, { labelIds: [7] })]);
  const edits = [
    assert.rejects(hooks.label.mutateAsync({ postId: 1, labelId: 1, on: true }), { status: 404 }),
    hooks.label.mutateAsync({ postId: 1, labelId: 2, on: true }),
    // Adding a label the post already has, and removing one it has: when these fail the post keeps its labels.
    assert.rejects(hooks.label.mutateAsync({ postId: 1, labelId: 5, on: true }), { status: 404 }),
    assert.rejects(hooks.label.mutateAsync({ postId: 2, labelId: 7, on: false }), { status: 404 }),
    hooks.label.mutateAsync({ postId: 2, labelId: 8, on: true }),
  ];
  await flush();
  assert.deepEqual(cards().map((c) => c.labelIds), [[1, 2, 5], [8]], 'shown at once');

  const gone = { error: 'Label not found', code: 'NOT_FOUND' };
  server.waiting('PUT', '/api/posts/1/labels/1').respond(404, gone);
  server.waiting('PUT', '/api/posts/1/labels/2').respond(204);
  server.waiting('PUT', '/api/posts/1/labels/5').respond(404, gone);
  server.waiting('DELETE', '/api/posts/2/labels/7').respond(404, gone);
  server.waiting('PUT', '/api/posts/2/labels/8').respond(204);
  await Promise.all(edits);
  assert.deepEqual(cards().map((c) => c.labelIds), [[2, 5], [7, 8]]);
  assert.deepEqual([detail('sc1')?.labelIds, detail('sc2')?.labelIds], [[2, 5], [7, 8]]);
});

test('overlapping folder toggles: only the toggle that failed is undone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1, { folderIds: [4] })]);
  const edits = [
    assert.rejects(hooks.folder.mutateAsync({ postId: 1, folderId: 3, on: true }), { status: 404 }),
    hooks.folder.mutateAsync({ postId: 1, folderId: 9, on: true }),
    assert.rejects(hooks.folder.mutateAsync({ postId: 1, folderId: 4, on: false }), { status: 404 }),
  ];
  await flush();
  assert.deepEqual(cards()[0]?.folderIds, [3, 9]);

  server.waiting('PUT', '/api/posts/1/folders/3').respond(404, { error: 'Folder not found', code: 'NOT_FOUND' });
  server.waiting('PUT', '/api/posts/1/folders/9').respond(204);
  server.waiting('DELETE', '/api/posts/1/folders/4').respond(404, { error: 'Folder not found', code: 'NOT_FOUND' });
  await Promise.all(edits);
  assert.deepEqual(cards()[0]?.folderIds, [4, 9]);
  assert.deepEqual(detail('sc1')?.folderIds, [4, 9]);
});

test('same post, two note edits in flight: the first failing does not undo the second', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1)]);
  const note = () => [detail('sc1')?.note, cards()[0]?.hasNote];

  const first = assert.rejects(hooks.update.mutateAsync({ postId: 1, note: 'a' }), { status: 500 });
  const second = hooks.update.mutateAsync({ postId: 1, note: 'ab' });
  await flush();
  assert.deepEqual(note(), ['ab', true]);
  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  await first;
  assert.deepEqual(note(), ['ab', true], 'the second edit is still showing while it is in flight');
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { hasNote: true }), { note: 'ab' }));
  await second;
  assert.deepEqual(note(), ['ab', true]);

  // The other way round: the first succeeds, the second fails and goes back to the first one's note.
  const third = hooks.update.mutateAsync({ postId: 1, note: 'c' });
  const fourth = assert.rejects(hooks.update.mutateAsync({ postId: 1, note: '' }), { status: 500 });
  await flush();
  assert.deepEqual(note(), ['', false]);
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { hasNote: true }), { note: 'c' }));
  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  await Promise.all([third, fourth]);
  assert.deepEqual(note(), ['c', true]);
});

test('same post, watched on then off in flight: a failure never undoes an edit that came after it', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1)]);
  const watched = () => [cards()[0]?.watched, detail('sc1')?.watched];
  const toggle = (value: boolean, outcome: 'fails' | 'works' = 'works') => {
    const done = hooks.update.mutateAsync({ postId: 1, watched: value });
    return outcome === 'works' ? done : assert.rejects(done, { status: 500 });
  };
  const answer = (status: 200 | 500, nth = 0) =>
    server.waiting('PATCH', '/api/posts/1', nth).respond(status, status === 200 ? detailOf(card(1)) : failure);

  // The first fails, the second succeeds: the post stays as the second edit left it.
  const [a1, a2] = [toggle(true, 'fails'), toggle(false)];
  await flush();
  assert.deepEqual(watched(), [false, false]);
  answer(500);
  await a1;
  assert.deepEqual(watched(), [false, false]);
  answer(200);
  await a2;
  assert.deepEqual(watched(), [false, false]);

  // Both fail, the earlier answer first: the post is back as it was before either.
  const [b1, b2] = [toggle(true, 'fails'), toggle(false, 'fails')];
  await flush();
  answer(500);
  await b1;
  assert.deepEqual(watched(), [false, false], 'the second edit is still showing');
  answer(500);
  await b2;
  assert.deepEqual(watched(), [false, false]);

  // Both fail, the later answer first: it hands back to the first, which then hands back to the original.
  const [c1, c2] = [toggle(true, 'fails'), toggle(false, 'fails')];
  await flush();
  answer(500, 1);
  await c2;
  assert.deepEqual(watched(), [true, true], 'the first edit shows again while it is in flight');
  answer(500);
  await c1;
  assert.deepEqual(watched(), [false, false]);

  // An older edit that fails after a newer one succeeded leaves what the newer one did.
  const [d1, d2] = [toggle(true, 'fails'), toggle(true)];
  await flush();
  answer(200, 1);
  await d2;
  answer(500);
  await d1;
  assert.deepEqual(watched(), [true, true]);
});

test('same post, one label toggled on, off and on again in flight: the first failing leaves the later ones alone', async () => {
  const server = fakeServer();
  const { hooks, cards, detail } = setup([card(1)]);
  const labels = () => [cards()[0]?.labelIds, detail('sc1')?.labelIds];
  const gone = { error: 'Label not found', code: 'NOT_FOUND' };

  const first = assert.rejects(hooks.label.mutateAsync({ postId: 1, labelId: 1, on: true }), { status: 404 });
  const second = hooks.label.mutateAsync({ postId: 1, labelId: 1, on: false });
  const third = hooks.label.mutateAsync({ postId: 1, labelId: 1, on: true });
  await flush();
  assert.deepEqual(labels(), [[1], [1]]);
  server.waiting('PUT', '/api/posts/1/labels/1').respond(404, gone);
  await first;
  assert.deepEqual(labels(), [[1], [1]], 'the later edits are still showing');
  server.waiting('DELETE', '/api/posts/1/labels/1').respond(204);
  await second;
  server.waiting('PUT', '/api/posts/1/labels/1').respond(204);
  await third;
  assert.deepEqual(labels(), [[1], [1]]);

  // Remove then re-add, both failing: back to what the post had before either.
  const fourth = assert.rejects(hooks.label.mutateAsync({ postId: 1, labelId: 1, on: false }), { status: 404 });
  const fifth = assert.rejects(hooks.label.mutateAsync({ postId: 1, labelId: 1, on: true }), { status: 404 });
  await flush();
  server.waiting('DELETE', '/api/posts/1/labels/1').respond(404, gone);
  server.waiting('PUT', '/api/posts/1/labels/1').respond(404, gone);
  await Promise.all([fourth, fifth]);
  assert.deepEqual(labels(), [[1], [1]]);
});

test('a list fetch already on its way cannot bring back the card as it was before the edit', async () => {
  const server = fakeServer();
  const { qc, hooks, cards } = setup([card(1), card(2)]);
  const list = postsWindowOptions(DEFAULT_QUERY, 0);
  const stop = new QueryObserver(qc, list).subscribe(() => {});
  void qc.refetchQueries({ queryKey: list.queryKey });
  await flush();
  const oldFetch = server.waiting('GET', '/api/posts/cards?ids=1,2');

  const edit = hooks.update.mutateAsync({ postId: 1, watched: true });
  await flush();
  assert.equal(cards()[0]?.watched, true, 'shown at once');

  // The answer the server gave before it had the edit arrives late.
  oldFetch.respond(200, { items: [card(1), card(2)] });
  await flush();
  assert.equal(cards()[0]?.watched, true, 'the late answer did not undo the edit');

  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_000 }));
  await edit;
  await flush();
  assert.equal(cards()[0]?.watched, true);
  // The cancelled fetch is made again now that the server has the edit, and that answer has it too. It slices
  // the same snapshot: an edit never takes a new one.
  server.waiting('GET', '/api/posts/cards?ids=1,2').respond(200, { items: [card(1, { watched: true }), card(2)] });
  await flush();
  assert.equal(cards()[0]?.watched, true);
  assert.deepEqual(server.log().filter((l) => l.startsWith('GET /api/posts')), ['GET /api/posts/cards?ids=1,2', 'GET /api/posts/cards?ids=1,2']);
  stop();
});

test('a detail fetch already on its way cannot bring back the post as it was before the edit', async () => {
  const server = fakeServer();
  const { qc, hooks, detail } = setup([card(1, { hasNote: true })], [{ note: 'old note' }]);
  const options = postOptions('sc1');
  // Fresh, so showing it does not fetch by itself; the only fetch is the one started below.
  const stop = new QueryObserver(qc, { ...options, staleTime: Infinity }).subscribe(() => {});
  void qc.refetchQueries({ queryKey: options.queryKey });
  await flush();
  const oldFetch = server.waiting('GET', '/api/posts/sc1');

  const edit = hooks.update.mutateAsync({ postId: 1, note: 'new note' });
  await flush();
  oldFetch.respond(200, detailOf(card(1, { hasNote: true }), { note: 'old note' }));
  await flush();
  assert.equal(detail('sc1')?.note, 'new note');

  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { hasNote: true }), { note: 'new note' }));
  await edit;
  await flush();
  server.waiting('GET', '/api/posts/sc1').respond(200, detailOf(card(1, { hasNote: true }), { note: 'new note' }));
  await flush();
  assert.deepEqual([detail('sc1')?.note, detail('sc1')?.hasNote], ['new note', true]);
  stop();
});

test('a failed edit fetches the cancelled list again and leaves the card as it was', async () => {
  const server = fakeServer();
  const { qc, hooks, cards } = setup([card(1)]);
  const list = postsWindowOptions(DEFAULT_QUERY, 0);
  const stop = new QueryObserver(qc, list).subscribe(() => {});
  void qc.refetchQueries({ queryKey: list.queryKey });
  await flush();
  server.waiting('GET', '/api/posts/cards?ids=1');

  const edit = assert.rejects(hooks.update.mutateAsync({ postId: 1, watched: true }), { status: 500 });
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  await edit;
  await flush();
  server.waiting('GET', '/api/posts/cards?ids=1').respond(200, { items: [card(1)] });
  await flush();
  assert.equal(cards()[0]?.watched, false);
  stop();
});

test('a note edit leaves the counts alone (they hold no note count), a watched edit does not', async () => {
  const server = fakeServer();
  const { qc, hooks } = setup([card(1)]);
  const stops = [new QueryObserver(qc, countsOptions()).subscribe(() => {})];
  await flush();
  server.waiting('GET', '/api/counts').respond(200, { total: 1, unwatched: 1, watched: 0, removed: 0, labels: {}, folders: {} });
  await flush();
  const before = server.log().length;

  const note = hooks.update.mutateAsync({ postId: 1, note: 'خبز' });
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { hasNote: true }), { note: 'خبز' }));
  await note;
  await flush();
  assert.deepEqual(server.log().slice(before), ['PATCH /api/posts/1'], 'no counts request after a note');

  const failed = hooks.update.mutateAsync({ postId: 1, note: 'more' }).catch(() => {});
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(500, failure);
  await failed;
  await flush();
  assert.deepEqual(server.log().slice(before), ['PATCH /api/posts/1', 'PATCH /api/posts/1'], 'nor after a failed one');

  // Only the watched flag is in the counts: an edit that sets it still refreshes them.
  const both = hooks.update.mutateAsync({ postId: 1, watched: true, note: 'again' });
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true, hasNote: true }), { note: 'again' }));
  await both;
  await flush();
  assert.equal(server.log().slice(before).at(-1), 'GET /api/counts');
  for (const stop of stops) stop();
});

test('a successful edit refetches the counts and no list', async () => {
  const server = fakeServer();
  const { qc, hooks, cards } = setup([card(1), card(2)]);
  const stops = [
    new QueryObserver(qc, countsOptions()).subscribe(() => {}),
    new QueryObserver(qc, postsWindowOptions(DEFAULT_QUERY, 0)).subscribe(() => {}),
    new QueryObserver(qc, postOptions('sc1')).subscribe(() => {}),
  ];
  await flush();
  // Showing the sidebar fetched the counts, and showing the detail fetched it (it is never fresh); the list
  // was already loaded and stays as it is.
  server.waiting('GET', '/api/counts').respond(200, { total: 2, unwatched: 2, watched: 0, removed: 0, labels: {}, folders: {} });
  server.waiting('GET', '/api/posts/sc1').respond(200, detailOf(card(1)));
  await flush();
  const before = server.log().length;

  const edit = hooks.update.mutateAsync({ postId: 1, watched: true });
  await flush();
  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_000 }));
  await edit;
  await flush();

  assert.deepEqual(server.log().slice(before), ['PATCH /api/posts/1', 'GET /api/counts']);
  assert.deepEqual(cards().map((c) => c.watched), [true, false]);
  for (const stop of stops) stop();
});

test('a post has one details key, whether its id comes as a number or as its address spells it (A19)', () => {
  // The neighbour prefetch and the move to the id address store the details by the post's id; the popup reads them
  // by the key in its address, a string. Two keys would show "Loading post…" again and miss every prefetch.
  assert.deepEqual(postOptions(42).queryKey, postOptions('42').queryKey);
});
