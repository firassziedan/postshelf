import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { ApiError } from '../api/client.ts';
import { createNoteDrafts } from './noteDrafts.ts';
import { createNoteSessions } from './noteSessions.ts';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

type Call = { note: string; resolve: () => void; reject: (error?: Error) => void };

function fakeSave() {
  const calls: Call[] = [];
  const save = (note: string) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ note, resolve, reject });
    });
  return { save, calls };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Drafts in a Map standing in for `localStorage`; `broken` makes every access throw. The password lock is off unless
 * `lockOn` says otherwise (null: nothing heard of it yet, as the sessions start).
 */
function setup(options: { broken?: boolean; lockOn?: boolean | null } = {}) {
  const items = new Map<string, string>();
  const drafts = createNoteDrafts(() => {
    if (options.broken) throw new Error('storage is blocked');
    return {
      get length() {
        return items.size;
      },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
  });
  const sessions = createNoteSessions(drafts);
  if (options.lockOn !== null) sessions.lockIs(options.lockOn ?? false);
  return { drafts, sessions, items, ...fakeSave() };
}

test('closing while the save fails keeps the draft: the next field for that post shows it as unsaved and Retry sends it again', async () => {
  const { sessions, drafts, save, calls } = setup();

  // Typing, then the popup closes: the field going away flushes, and that save fails.
  const first = sessions.acquire(7, 'old', save);
  first.change('خبز for later');
  void first.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(drafts.get(7)?.text, 'خبز for later', 'on disk, so a reload cannot lose it either');

  // The post is opened again (the cache has rolled the note back to "old").
  const second = sessions.acquire(7, 'old', save);
  assert.equal(second, first);
  assert.equal(second.getDraft(), 'خبز for later');
  assert.equal(second.getStatus(), 'error');

  const retry = second.flush();
  assert.equal(calls[1]?.note, 'خبز for later');
  calls[1]?.resolve();
  await retry;
  assert.equal(second.getStatus(), 'saved');
  assert.equal(drafts.get(7), undefined, 'confirmed by the server: the draft is gone');
});

test('reopening a post while its save is in flight, then the save failing, leaves an unsaved draft that Retry re-sends', async () => {
  const { sessions, drafts, save, calls } = setup();

  const first = sessions.acquire(7, 'old', save);
  first.change('new');
  void first.flush(); // in flight; the cache now holds "new" optimistically

  // The new field is handed the cache's optimistic "new" as the note, which must not become its baseline.
  const second = sessions.acquire(7, 'new', save);
  assert.equal(second, first, 'the post still has work in flight: that work is what the field must show');
  assert.equal(second.getDraft(), 'new');

  calls[0]?.reject(new Error('down')); // the cache rolls back to "old"
  await settle();
  assert.equal(second.getStatus(), 'error');
  assert.equal(second.getDraft(), 'new');
  assert.equal(drafts.get(7)?.text, 'new');

  const retry = second.flush();
  assert.equal(calls.length, 2, '"new" is not "unchanged": the server never had it');
  assert.equal(calls[1]?.note, 'new');
  calls[1]?.resolve();
  await retry;
  assert.equal(second.getStatus(), 'saved');
  assert.equal(drafts.get(7), undefined);
});

test('a draft from an earlier visit seeds the field as unsaved', async () => {
  const { sessions, drafts, save, calls } = setup();
  drafts.set(7, 'typed last week');

  const note = sessions.acquire(7, 'on the server', save);
  assert.equal(note.getDraft(), 'typed last week');
  assert.equal(note.getStatus(), 'error');
  const retry = note.flush();
  assert.equal(calls[0]?.note, 'typed last week');
  calls[0]?.resolve();
  await retry;
  assert.equal(drafts.get(7), undefined);
});

test('a stored draft that is already what the server has is dropped', () => {
  const { sessions, drafts, save } = setup();
  drafts.set(7, 'same');
  const note = sessions.acquire(7, 'same', save);
  assert.equal(note.getStatus(), 'idle');
  assert.equal(drafts.get(7), undefined);
});

test('a post with nothing pending is not kept: the next field starts from the note it is given', async () => {
  const { sessions, save, calls } = setup();

  const first = sessions.acquire(7, 'old', save);
  first.change('new');
  const done = first.flush();
  calls[0]?.resolve();
  await done;

  const second = sessions.acquire(7, 'new', save);
  assert.notEqual(second, first);
  assert.equal(second.getDraft(), 'new');
  assert.equal(second.getStatus(), 'idle');
});

test('posts do not share anything', async () => {
  const { sessions, drafts, save, calls } = setup();

  const a = sessions.acquire(1, 'a', save);
  const b = sessions.acquire(2, 'b', save);
  a.change('draft for 1');
  void a.flush();
  calls[0]?.reject(new Error('down'));
  await settle();

  assert.equal(drafts.get(1)?.text, 'draft for 1');
  assert.equal(drafts.get(2), undefined);
  assert.equal(sessions.acquire(2, 'b', save).getDraft(), 'b');
  assert.equal(b.getStatus(), 'idle');
});

test('without usable storage everything still works for as long as the page lives', async () => {
  const { sessions, save, calls } = setup({ broken: true });

  const first = sessions.acquire(7, 'old', save);
  first.change('new');
  void first.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(first.getStatus(), 'error');

  const second = sessions.acquire(7, 'old', save);
  assert.equal(second, first, 'the draft is kept in memory');
  assert.equal(second.getDraft(), 'new');
  const retry = second.flush();
  calls[1]?.resolve();
  await retry;
  assert.equal(second.getStatus(), 'saved');
});

/** Where the count of the drafts the lock deleted is kept, for the app to say as it opens (A14b). */
const DELETED = 'igd.notesDeletedByLock';

/** The server's refusal of a locked dashboard, as the note's save gets it. */
const locked = () => new ApiError(401, 'LOCKED', 'The dashboard is locked.');

test('a save refused because the dashboard locked keeps nothing on disk, and the purge keeps nothing in memory', async () => {
  const { sessions, drafts, save, calls } = setup();

  // Typing when the session ends: the save is refused as LOCKED.
  const note = sessions.acquire(7, 'old', save);
  note.change('خاص: ملاحظة لم تُحفظ');
  void note.flush();
  calls[0]?.reject(locked());
  await settle();
  assert.equal(drafts.get(7), undefined, 'nothing a person at this browser could read while it is locked');

  // The page locks: the purge empties the sessions.
  sessions.clear();
  assert.equal(note.getDraft(), '', 'the text is gone from the controller too');
  const next = sessions.acquire(7, 'old', save);
  assert.notEqual(next, note, 'the post is not remembered: its next field starts from the server');
  assert.equal(next.getDraft(), 'old');
  assert.equal(next.getStatus(), 'idle');
});

test('the purge stops a note mid-save: its answer, whatever it is, keeps nothing and sends nothing more', async () => {
  const { sessions, drafts, save, calls } = setup();
  const note = sessions.acquire(7, 'old', save);
  note.change('first');
  void note.flush();
  note.change('second, typed while the first was on its way');
  sessions.clear();
  calls[0]?.reject(new Error('down'));
  await settle();
  mock.timers.tick(10_000);
  await settle();
  assert.equal(drafts.get(7), undefined, 'a failure after the purge keeps no draft');
  assert.deepEqual(calls.map((c) => c.note), ['first'], 'and the text typed meanwhile is never sent');

  // The field going away as the page locks flushes it: nothing is sent, nothing is kept.
  await note.flush({ unloading: true });
  assert.equal(calls.length, 1);
  assert.equal(drafts.get(7), undefined);
  assert.equal(sessions.acquire(7, 'old', save).getDraft(), 'old');
});

test('the purge leaves no draft on disk, not even one kept from a failure before the lock went on', async () => {
  const { sessions, drafts, items, save, calls } = setup();
  drafts.set(3, 'a draft of another post, from an earlier visit');
  const note = sessions.acquire(7, 'old', save);
  note.change('kept from a failure');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  note.change('kept from a failure, and more');
  void note.flush();
  assert.equal(drafts.get(7)?.text, 'kept from a failure, and more', 'with the lock off, a kept draft follows the text');
  sessions.clear();
  // Only how many it deleted stays, for the app to say as it opens again (A14b).
  const counted = [[DELETED, '2']];
  assert.deepEqual([...items.entries()], counted, 'nothing a person at this browser could read while it is locked');
  calls[1]?.reject(new Error('down'));
  await settle();
  assert.deepEqual([...items.entries()], counted, 'nor once the save on its way has failed');
});

test('while the lock is on, a failed save keeps its text in memory only, and the drafts kept from before are deleted', async () => {
  const { sessions, drafts, items, save, calls } = setup();
  drafts.set(3, 'typed while the lock was off');
  const note = sessions.acquire(7, 'old', save);
  note.change('kept from a failure while the lock was off');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(drafts.get(7)?.text, 'kept from a failure while the lock was off');

  // The lock goes on: what was on disk goes, and the note waiting for its Retry keeps its text, in memory only.
  sessions.lockIs(true);
  const counted = [[DELETED, '2']];
  assert.deepEqual([...items.entries()], counted, 'only how many were deleted');
  note.change('more, typed with the lock on');
  assert.deepEqual([...items.entries()], counted, 'typing writes nothing to disk');
  const leaving = note.flush({ unloading: true });
  assert.deepEqual([...items.entries()], counted, 'nor does leaving the page');
  calls[1]?.reject(new Error('down'));
  await leaving;
  assert.deepEqual([...items.entries()], counted, 'nor a failure');
  assert.equal(note.getStatus(), 'error');
  assert.equal(sessions.acquire(7, 'old', save).getDraft(), 'more, typed with the lock on', 'Retry still has it');

  const other = sessions.acquire(8, 'b', save);
  other.change('another note');
  void other.flush();
  calls[2]?.reject(new Error('down'));
  await settle();
  assert.equal(drafts.get(8), undefined, 'a note that fails with the lock on is never written');
});

test('until the page knows the lock is off, nothing goes to disk, and nothing there is deleted', async () => {
  const { sessions, drafts, save, calls } = setup({ lockOn: null });
  drafts.set(3, 'from an earlier visit, the lock off then');
  // What main.tsx says while the status is unknown, after a first status read that failed too.
  sessions.lockIs(null);
  assert.equal(drafts.get(3)?.text, 'from an earlier visit, the lock off then', 'not known is not on: nothing is deleted');
  const note = sessions.acquire(7, 'old', save);
  note.change('new');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(drafts.get(7), undefined);
  assert.equal(drafts.get(3)?.text, 'from an earlier visit, the lock off then', 'it may be the lock is off: then it is announced');
  sessions.lockIs(null);
  assert.equal(drafts.get(3)?.text, 'from an earlier visit, the lock off then', 'nor when it is said again');
  // A reload with the lock off: the status says so before the announcement runs, and the draft must still be there.
  sessions.lockIs(false);
  assert.equal(drafts.get(3)?.text, 'from an earlier visit, the lock off then', 'off: the drafts from before stay, to be announced');
  note.change('newer');
  assert.equal(drafts.get(7)?.text, 'newer', 'off: kept on disk again, and it follows the text');
  sessions.lockIs(false);
  assert.deepEqual(
    [drafts.get(3)?.text, drafts.get(7)?.text],
    ['from an earlier visit, the lock off then', 'newer'],
    'every auth change says it again, and nothing is deleted',
  );
});

test('the drafts the lock deletes are counted, the number alone, and a later deletion adds to the count', () => {
  const { sessions, drafts, items } = setup({ lockOn: null });
  drafts.set(3, 'typed while the lock was off');
  drafts.set(4, 'and another');
  sessions.lockIs(true);
  assert.deepEqual([...items.entries()], [[DELETED, '2']], 'how many, and nothing of what they said or which posts');
  sessions.lockIs(true);
  assert.deepEqual([...items.entries()], [[DELETED, '2']], 'none left to delete: nothing more counted');
  // Turned off and on again elsewhere before this browser opened the app, with a note failing meanwhile.
  sessions.lockIs(false);
  drafts.set(5, 'typed while it was off again');
  sessions.lockIs(true);
  assert.deepEqual([...items.entries()], [[DELETED, '3']]);
});

test("the purge's deletion is counted too: a browser can first hear of the lock from a LOCKED answer, before its status", () => {
  const { sessions, drafts, items } = setup();
  drafts.set(3, 'typed while the lock was off');
  sessions.clear();
  sessions.lockIs(true); // the status that follows: nothing is left to delete
  assert.deepEqual([...items.entries()], [[DELETED, '1']]);
});

test('no draft deleted, nothing counted', () => {
  const { sessions, items } = setup({ lockOn: null });
  sessions.lockIs(true);
  sessions.clear();
  assert.deepEqual([...items.keys()], []);
});

test('the tab that turned the lock on, having said in Settings that it deletes the drafts, keeps no count of them', () => {
  // Its status read after the enable says on: the drafts go, counted as anywhere, and then the count goes.
  const { sessions, drafts, items } = setup();
  drafts.set(3, 'warned of in Settings');
  sessions.lockIs(true);
  assert.deepEqual([...items.entries()], [[DELETED, '1']]);
  sessions.turnedOnHere();
  assert.deepEqual([...items.keys()], [], 'this browser is not told a second time');

  // That read failed, so the page still thinks the lock off: the drafts go now, uncounted.
  const unread = setup();
  unread.drafts.set(3, 'warned of in Settings');
  unread.sessions.turnedOnHere();
  assert.deepEqual([...unread.items.keys()], []);
});

test('a note is unsaved in memory only while its save failed or is on its way, and the lock is on or not known yet', async () => {
  for (const lockOn of [true, null]) {
    const { sessions, save, calls } = setup({ lockOn });
    const note = sessions.acquire(7, 'old', save);
    assert.equal(sessions.unsavedInMemory(), false, 'a note opened, nothing typed');
    note.change('new');
    assert.equal(sessions.unsavedInMemory(), true, 'typed, waiting to be sent');
    void note.flush();
    calls[0]?.reject(new Error('down'));
    await settle();
    assert.equal(sessions.unsavedInMemory(), true, 'its save failed: only this page has it');
    const retry = note.flush();
    assert.equal(sessions.unsavedInMemory(), true, 'on its way');
    calls[1]?.resolve();
    await retry;
    assert.equal(sessions.unsavedInMemory(), false, 'saved');

    const other = sessions.acquire(8, 'b', save);
    other.change('another note');
    void other.flush();
    calls[2]?.reject(new Error('down'));
    await settle();
    assert.equal(sessions.unsavedInMemory(), true);
    sessions.clear();
    assert.equal(sessions.unsavedInMemory(), false, 'the page locked: nothing is left to lose');
  }

  const { sessions, drafts, save, calls } = setup();
  const note = sessions.acquire(7, 'old', save);
  note.change('new');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(drafts.get(7)?.text, 'new');
  assert.equal(sessions.unsavedInMemory(), false, 'the lock off: on disk, so a reload brings it back');
  sessions.lockIs(true);
  assert.equal(sessions.unsavedInMemory(), true, 'the lock goes on: its draft is deleted, and its text is in memory only');
});
