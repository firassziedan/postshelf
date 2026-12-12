import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { announceNotesDeletedByLock, announceUnsavedNotes, createNoteDrafts, loadPostForDraft, unsavedNotesMessage } from './noteDrafts.ts';
import type { DraftPost } from './noteDrafts.ts';

/** A `localStorage` stand-in that remembers what it is given. */
function fakeStorage() {
  const items = new Map<string, string>();
  return {
    items,
    storage: {
      get length() {
        return items.size;
      },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    },
  };
}

const throwing = () => {
  throw new Error('storage is blocked');
};

test('a draft is kept per post, text and all, and can be taken away', () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage, () => 1_800_000_000_000);

  assert.equal(drafts.get(7), undefined);
  drafts.set(7, 'test note خبز');
  drafts.set(8, '');
  assert.deepEqual(drafts.get(7), { text: 'test note خبز', at: 1_800_000_000_000 });
  assert.deepEqual(drafts.get(8), { text: '', at: 1_800_000_000_000 }, 'an emptied note is a draft too');
  drafts.remove(7);
  assert.equal(drafts.get(7), undefined);
  assert.equal(drafts.get(8)?.text, '');
});

test('a newer draft replaces the older one of the same post', () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  drafts.set(7, 'one');
  drafts.set(7, 'two');
  assert.equal(drafts.get(7)?.text, 'two');
  assert.equal(drafts.count(), 1);
});

test('count and list see only drafts: other keys and damaged values are left out', () => {
  const { storage, items } = fakeStorage();
  const drafts = createNoteDrafts(() => storage, () => 5);
  items.set('theme', 'dark');
  items.set('noteDraft:9', '{"text":1}');
  items.set('noteDraft:10', 'not json');
  items.set('noteDraft:abc', JSON.stringify({ text: 'x', at: 1 }));
  drafts.set(1, 'a');
  drafts.set(2, 'b');

  assert.equal(drafts.count(), 2);
  assert.deepEqual(
    drafts.list().map((d) => [d.postId, d.text]),
    [
      [1, 'a'],
      [2, 'b'],
    ],
  );
  assert.equal(drafts.get(9), undefined);
  assert.equal(drafts.get(10), undefined);
});

test('clear removes every draft, damaged ones too, and nothing else, and says how many', () => {
  const { storage, items } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  items.set('theme', 'dark');
  items.set('noteDraft:10', 'not json, but maybe text');
  drafts.set(1, 'a');
  drafts.set(2, 'b');
  drafts.deletedByLock.add(4);
  assert.equal(drafts.clear(), 3);
  assert.deepEqual([...items.keys()], ['theme', 'igd.notesDeletedByLock'], 'the count is no draft');
  assert.equal(drafts.clear(), 0);
});

test('the count of drafts the lock deleted is a number alone: added to, taken once, or dropped', () => {
  const { storage, items } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  assert.equal(drafts.deletedByLock.take(), 0, 'none yet');
  drafts.deletedByLock.add(2);
  drafts.deletedByLock.add(1);
  assert.deepEqual([...items.entries()], [['igd.notesDeletedByLock', '3']]);
  assert.equal(drafts.deletedByLock.take(), 3);
  assert.deepEqual([...items.keys()], [], 'taken, and gone');
  assert.equal(drafts.deletedByLock.take(), 0);
  drafts.deletedByLock.add(1);
  drafts.deletedByLock.drop();
  assert.deepEqual([...items.keys()], [], 'dropped unread');
  items.set('igd.notesDeletedByLock', 'not a number');
  assert.equal(drafts.deletedByLock.take(), 0, 'damaged: nothing to say');
});

test('storage that is blocked or full never throws: reading finds nothing, writing does nothing', () => {
  const drafts = createNoteDrafts(throwing);
  assert.equal(drafts.get(1), undefined);
  assert.doesNotThrow(() => drafts.set(1, 'x'));
  assert.doesNotThrow(() => drafts.remove(1));
  assert.equal(drafts.clear(), 0);
  assert.equal(drafts.count(), 0);
  assert.deepEqual(drafts.list(), []);
  assert.doesNotThrow(() => drafts.deletedByLock.add(1));
  assert.equal(drafts.deletedByLock.take(), 0);
  assert.doesNotThrow(() => drafts.deletedByLock.drop());

  const { storage } = fakeStorage();
  const full = createNoteDrafts(() => ({
    ...storage,
    setItem: throwing,
  }));
  assert.doesNotThrow(() => full.set(1, 'x'));
});

test('as the app opens, the drafts the lock deleted are said once, by how many, and the count goes', () => {
  const { storage, items } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  const shown: string[] = [];
  const toasts = { notice: (message: string) => void shown.push(message) };
  announceNotesDeletedByLock(drafts, toasts);
  assert.deepEqual(shown, [], 'none deleted: nothing said');
  drafts.deletedByLock.add(1);
  announceNotesDeletedByLock(drafts, toasts);
  assert.deepEqual(shown, ['1 unsaved note kept in this browser was deleted when the password lock turned on.']);
  assert.deepEqual([...items.keys()], []);
  announceNotesDeletedByLock(drafts, toasts);
  assert.equal(shown.length, 1, 'said once');
  drafts.deletedByLock.add(2);
  drafts.deletedByLock.add(1);
  announceNotesDeletedByLock(drafts, toasts);
  assert.equal(shown[1], '3 unsaved notes kept in this browser were deleted when the password lock turned on.');

  // Storage blocked: nothing was counted, and nothing is said.
  const blocked = createNoteDrafts(throwing);
  blocked.deletedByLock.add(2);
  announceNotesDeletedByLock(blocked, toasts);
  assert.equal(shown.length, 2);
});

test('the start-up message counts the notes that could not be saved', () => {
  assert.equal(unsavedNotesMessage(1), "1 note couldn't be saved. Open the post to retry.");
  assert.equal(unsavedNotesMessage(2), "2 notes couldn't be saved. Open the post to retry.");
});

type Shown = { message: string; action?: { label: string; to: string } };

/** Start-up as the app does it, against a server that knows the given posts (others are 404, `null`: unreachable). */
async function startUp(drafts: ReturnType<typeof createNoteDrafts>, server: Record<number, Partial<DraftPost>> | null) {
  const shown: Shown[] = [];
  const toasts = { info: (message: string, action?: Shown['action']) => void shown.push(action ? { message, action } : { message }) };
  await announceUnsavedNotes(drafts, toasts, async (postId) => {
    if (server === null) throw new Error('Cannot reach the dashboard server. Is it running?');
    const post = server[postId];
    return post ? { id: postId, shortcode: `P${postId}`, ownerUsername: null, note: '', ...post } : null;
  });
  return shown;
}

test('no drafts, no toast', async () => {
  const { storage } = fakeStorage();
  assert.deepEqual(await startUp(createNoteDrafts(() => storage), {}), []);
});

test('a draft the server has after all, or whose post is gone, is dropped without a word', async () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  drafts.set(1, 'buy flour'); // the save sent as the page closed reached the server
  drafts.set(2, 'orphan'); // the post no longer exists
  assert.deepEqual(await startUp(drafts, { 1: { note: 'buy flour' } }), []);
  assert.equal(drafts.count(), 0);
  assert.deepEqual(await startUp(drafts, {}), [], 'and it does not come back at the next start');
});

test('drafts the server does not have are kept and announced by post, with a link to the first at its id', async () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  drafts.set(1, 'my note');
  drafts.set(3, 'another');
  drafts.set(4, 'saved');
  const shown = await startUp(drafts, { 1: { ownerUsername: 'chef_ali', note: 'older' }, 3: {}, 4: { note: 'saved' } });
  assert.deepEqual(shown, [
    { message: "2 notes couldn't be saved: @chef_ali and P3. Open the posts to retry.", action: { label: 'Open', to: '/p/1' } },
  ]);
  assert.deepEqual(drafts.list().map((d) => d.postId), [1, 3]);

  drafts.remove(3);
  assert.deepEqual(await startUp(drafts, { 1: { ownerUsername: 'chef_ali' } }), [
    { message: "1 note couldn't be saved: @chef_ali. Open the post to retry.", action: { label: 'Open', to: '/p/1' } },
  ]);
});

test('many posts are named a few at a time', async () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  const server: Record<number, Partial<DraftPost>> = {};
  for (const id of [1, 2, 3, 4, 5]) {
    drafts.set(id, `note ${id}`);
    server[id] = { ownerUsername: `user${id}` };
  }
  const [toast] = await startUp(drafts, server);
  assert.equal(toast.message, "5 notes couldn't be saved: @user1, @user2, @user3 and 2 more. Open the posts to retry.");
});

test('when the server cannot be asked, every draft is kept and announced as before', async () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  drafts.set(1, 'a');
  drafts.set(2, 'b');
  assert.deepEqual(await startUp(drafts, null), [{ message: "2 notes couldn't be saved. Open the post to retry." }]);
  assert.equal(drafts.count(), 2);
});

test('a draft typed again while the check was running is not dropped', async () => {
  const { storage } = fakeStorage();
  const drafts = createNoteDrafts(() => storage);
  drafts.set(1, 'old');
  const shown: string[] = [];
  await announceUnsavedNotes(drafts, { info: (message: string) => void shown.push(message) }, async (postId) => {
    drafts.set(1, 'newer'); // the user opened the post and typed meanwhile
    return { id: postId, shortcode: 'P1', ownerUsername: null, note: 'old' };
  });
  assert.equal(drafts.get(1)?.text, 'newer');
  assert.deepEqual(shown, [], 'it is being worked on: nothing to announce');
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('a post is looked up by id: missing is null, unreachable is an error', async () => {
  const detail = { id: 7, shortcode: 'P7', ownerUsername: 'x', note: 'n' };
  globalThis.fetch = (async (path: string) =>
    path === '/api/posts/7' ? Response.json(detail) : Response.json({ error: 'Post 8 not found', code: 'NOT_FOUND' }, { status: 404 })) as typeof fetch;
  assert.deepEqual(await loadPostForDraft(7), detail);
  assert.equal(await loadPostForDraft(8), null);
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  await assert.rejects(loadPostForDraft(7), { status: 0 });
});
