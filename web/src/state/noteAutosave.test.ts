import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { createNoteAutosave, NOTE_SAVE_DELAY_MS } from './noteAutosave.ts';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

type Call = { note: string; unloading: boolean; resolve: () => void; reject: (error?: Error) => void };

/** A `save` that records each request and lets the test decide when and how it ends. */
function fakeSave() {
  const calls: Call[] = [];
  const save = (note: string, options: { unloading: boolean }) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ note, unloading: options.unloading, resolve, reject });
    });
  return { save, calls, notes: () => calls.map((c) => c.note) };
}

/** Lets promise continuations run (timers are mocked; setImmediate is not). */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('typing is saved once, 600 ms after it stops, with the newest text', () => {
  const { save, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });
  assert.equal(NOTE_SAVE_DELAY_MS, 600);

  note.change('t');
  mock.timers.tick(400);
  note.change('te');
  mock.timers.tick(599);
  assert.deepEqual(notes(), [], 'each keystroke restarts the wait');
  mock.timers.tick(1);
  assert.deepEqual(notes(), ['te']);
});

test('a note that has not changed is never sent', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: 'kept', save });

  await note.flush();
  note.change('kept!');
  note.change('kept');
  mock.timers.tick(5_000);
  await note.flush();
  assert.equal(calls.length, 0);
  assert.equal(note.getStatus(), 'idle', 'nothing was saved, so there is nothing to confirm');
});

test('flushing saves at once and the wait that was running does not save it a second time', () => {
  const { save, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('bread');
  void note.flush();
  assert.deepEqual(notes(), ['bread']);
  mock.timers.tick(5_000);
  assert.deepEqual(notes(), ['bread']);
});

test('the status says Saving while changes are waiting or on their way, then Saved', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });
  assert.equal(note.getStatus(), 'idle');

  note.change('x');
  assert.equal(note.getStatus(), 'saving', 'waiting for typing to stop');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  assert.equal(note.getStatus(), 'saving', 'request on its way');
  calls[0]?.resolve();
  await settle();
  assert.equal(note.getStatus(), 'saved');

  note.change('xy');
  assert.equal(note.getStatus(), 'saving');
  note.change('x');
  assert.equal(note.getStatus(), 'saved', 'typed back to what is stored: nothing left to save');
  mock.timers.tick(5_000);
  assert.equal(calls.length, 1);
});

test('listeners hear status changes until they unsubscribe', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });
  const heard: string[] = [];
  const stop = note.subscribe(() => heard.push(note.getStatus()));

  note.change('a');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  calls[0]?.resolve();
  await settle();
  assert.deepEqual(heard, ['saving', 'saved']);

  stop();
  note.change('ab');
  assert.deepEqual(heard, ['saving', 'saved']);
});

test('only one request runs at a time, and the newest text follows the one on its way', async () => {
  const { save, calls, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  note.change('ab');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  assert.deepEqual(notes(), ['a'], 'the second wait ended while the first request was still out');

  calls[0]?.resolve();
  await settle();
  assert.deepEqual(notes(), ['a', 'ab']);
  assert.equal(note.getStatus(), 'saving');
  calls[1]?.resolve();
  await settle();
  assert.equal(note.getStatus(), 'saved');
});

test('typing again while a request is out does not skip the wait for the follow-up', async () => {
  const { save, calls, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  note.change('ab');
  calls[0]?.resolve();
  await settle();
  assert.deepEqual(notes(), ['a'], 'still typing: the follow-up waits for the pause');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  assert.deepEqual(notes(), ['a', 'ab']);
});

test('deleting back to the stored text while a request is out still sends the deletion', async () => {
  const { save, calls, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  note.change('');
  assert.equal(note.getStatus(), 'saving', 'the request for "a" is still out');
  calls[0]?.resolve();
  await settle();
  assert.deepEqual(notes(), ['a', ''], 'the server has "a" now; the empty note must follow');
  calls[1]?.resolve();
  await settle();
  assert.equal(note.getStatus(), 'saved');
});

test('a failed save keeps the text, says so, and is retried by the next flush', async () => {
  const { save, calls, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('خبز');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(note.getStatus(), 'error');
  mock.timers.tick(5_000);
  assert.deepEqual(notes(), ['خبز'], 'no retry loop on its own');

  const retry = note.flush();
  assert.deepEqual(notes(), ['خبز', 'خبز']);
  calls[1]?.resolve();
  await retry;
  assert.equal(note.getStatus(), 'saved');
});

test('typing after a failure clears the error and saves again after the pause', async () => {
  const { save, calls, notes } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(note.getStatus(), 'error');

  note.change('ab');
  assert.equal(note.getStatus(), 'saving');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  assert.deepEqual(notes(), ['a', 'ab']);
});

test('a save that throws at once counts as a failure, not a crash', async () => {
  const note = createNoteAutosave({
    initial: '',
    save: () => {
      throw new Error('boom');
    },
  });
  note.change('a');
  await note.flush();
  assert.equal(note.getStatus(), 'error');
});

test('leaving the page flushes with the unloading flag, for that round only', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  void note.flush();
  assert.equal(calls[0]?.unloading, false);

  note.change('ab');
  void note.flush({ unloading: true });
  // The first request is still out, so the follow-up is queued; it goes out with the flag once that ends.
  calls[0]?.resolve();
  await settle();
  assert.equal(calls[1]?.note, 'ab');
  assert.equal(calls[1]?.unloading, true);
  calls[1]?.resolve();
  await settle();

  // If leaving was called off, later saves are ordinary ones again.
  note.change('abc');
  void note.flush();
  assert.equal(calls[2]?.note, 'abc');
  assert.equal(calls[2]?.unloading, false);
  calls[2]?.resolve();
  await settle();

  // A flush for leaving that has nothing to save does not leave the flag behind either.
  void note.flush({ unloading: true });
  note.change('abcd');
  void note.flush();
  assert.equal(calls[3]?.unloading, false);
});

test('each note saves only through its own save function', async () => {
  // Two posts, one after the other: the draft of the first must never reach the second.
  const sent: string[] = [];
  const noteFor = (postId: string, initial: string) =>
    createNoteAutosave({
      initial,
      save: async (text) => {
        sent.push(`${postId}:${text}`);
      },
    });

  const a = noteFor('A', 'old A');
  a.change('draft for A');
  const b = noteFor('B', 'old B');
  b.change('draft for B');
  await a.flush();
  await b.flush();
  mock.timers.tick(5_000);
  assert.deepEqual(sent, ['A:draft for A', 'B:draft for B']);
});

test('a retry after a failure says Saving while it is on its way, not Not saved', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(note.getStatus(), 'error');

  const retry = note.flush();
  assert.equal(note.getStatus(), 'saving', 'the retry is out: the field must not keep saying Not saved');
  calls[1]?.resolve();
  await retry;
  assert.equal(note.getStatus(), 'saved');
});

test('typing after a failure says Saving once the pause is over and the request is out', async () => {
  const { save, calls } = fakeSave();
  const note = createNoteAutosave({ initial: '', save });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();

  note.change('ab');
  mock.timers.tick(NOTE_SAVE_DELAY_MS);
  assert.equal(calls[1]?.note, 'ab');
  assert.equal(note.getStatus(), 'saving');
  calls[1]?.reject(new Error('still down'));
  await settle();
  assert.equal(note.getStatus(), 'error', 'and it goes back to Not saved when that fails too');
});

// ---------------------------------------------------------------------------------------------------
// Drafts that are kept when a save fails
// ---------------------------------------------------------------------------------------------------

/** A `persist` that records what the controller asks for, standing in for the drafts on disk. */
function fakePersist(over: { write?: (text: string) => void } = {}) {
  const ops: string[] = [];
  return {
    ops,
    persist: {
      write: (text: string) => {
        over.write?.(text);
        ops.push(`write:${text}`);
      },
      clear: () => void ops.push('clear'),
    },
  };
}

test('a draft whose save failed is written down, and a confirmed save removes it again', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: 'old', save, persist });

  note.change('new');
  assert.deepEqual(ops, [], 'nothing is written while a save may still work');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.deepEqual(ops, ['write:new']);

  const retry = note.flush();
  calls[1]?.resolve();
  await retry;
  assert.deepEqual(ops, ['write:new', 'clear']);
});

test('a note that never failed is never written down', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: '', save, persist });

  note.change('fine');
  const done = note.flush();
  calls[0]?.resolve();
  await done;
  assert.deepEqual(ops, []);
});

test('a field that starts from a stored draft is unsaved, shows the draft, and saving it clears the draft', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: 'on the server', unsaved: 'خبز typed offline', save, persist });

  assert.equal(note.getDraft(), 'خبز typed offline');
  assert.equal(note.getStatus(), 'error', 'it is not on the server: Not saved, with a Retry');
  const retry = note.flush();
  assert.equal(calls[0]?.note, 'خبز typed offline');
  assert.equal(note.getStatus(), 'saving');
  calls[0]?.resolve();
  await retry;
  assert.equal(note.getStatus(), 'saved');
  assert.deepEqual(ops, ['clear']);
});

test('a stored draft that is the server text is not a draft at all', () => {
  const { save } = fakeSave();
  const note = createNoteAutosave({ initial: 'same', unsaved: 'same', save });
  assert.equal(note.getStatus(), 'idle');
  assert.equal(note.getDraft(), 'same');
});

test('while a draft is stored it follows the text, and typing back to the server text removes it', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: '', save, persist });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  note.change('ab');
  note.change('');
  assert.deepEqual(ops, ['write:a', 'write:ab', 'clear']);
});

test('a save that lands while newer text waits leaves the newer text stored', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: '', save, persist });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  void note.flush(); // the retry of "a" is out
  note.change('ab');
  calls[1]?.resolve();
  await settle();
  assert.equal(note.getStatus(), 'saving', '"ab" is still waiting for its pause');
  assert.equal(ops[ops.length - 1], 'write:ab', 'the stored text is now "ab", not the stale "a" and not nothing');
  assert.equal(ops.includes('clear'), false);
});

test('leaving the page writes the draft down before the request, in case the page goes first', async () => {
  const { save, calls } = fakeSave();
  const { persist, ops } = fakePersist();
  const note = createNoteAutosave({ initial: '', save, persist });

  note.change('last words');
  void note.flush({ unloading: true });
  assert.deepEqual(ops, ['write:last words']);
  calls[0]?.resolve();
  await settle();
  assert.deepEqual(ops, ['write:last words', 'clear'], 'if the page is still here, the confirmed save removes it');
});

test('storage that throws never breaks saving', async () => {
  const { save, calls } = fakeSave();
  const { persist } = fakePersist({
    write: () => {
      throw new Error('quota');
    },
  });
  const note = createNoteAutosave({
    initial: '',
    save,
    persist: {
      write: persist.write,
      clear: () => {
        throw new Error('blocked');
      },
    },
  });

  note.change('a');
  void note.flush();
  calls[0]?.reject(new Error('down'));
  await settle();
  assert.equal(note.getStatus(), 'error');
  const retry = note.flush();
  calls[1]?.resolve();
  await retry;
  assert.equal(note.getStatus(), 'saved');
});
