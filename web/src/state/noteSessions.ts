import { noteDrafts } from './noteDrafts.ts';
import type { NoteDrafts } from './noteDrafts.ts';
import { createNoteAutosave } from './noteAutosave.ts';
import type { NoteAutosave, NoteAutosaveOptions } from './noteAutosave.ts';

/**
 * Which note field is working on which post, outside React. A note field comes and goes with the post popup,
 * but its work does not: a save that is in flight, or that has failed and is waiting for a retry, belongs
 * to the post, so the next field to open that post is handed the same controller instead of a new one built
 * from the post as the cache shows it. The cache shows the optimistic note (what was just typed, which
 * the server may never have had), and that must never become the baseline of "unchanged", or the failed
 * text could not be sent again and the field would show something the server does not have.
 *
 * A post with nothing pending is not remembered; its next field starts from the note it is given (the
 * server's), plus a draft kept on disk from an earlier failure, which it starts with as unsaved.
 *
 * Drafts go on disk only while the password lock is known to be off (`lockIs`). On disk, anyone at this browser could
 * read them while the dashboard is locked, so while the lock is on a note whose save failed is kept in memory only, for
 * its Retry, until the page closes or locks (leaving the page asks first: `unsavedInMemory`), and the drafts kept from
 * before are deleted. How many is kept, the number alone, so that the app says so as it opens (A14b).
 */
export function createNoteSessions(drafts: Pick<NoteDrafts, 'get' | 'set' | 'remove' | 'clear' | 'deletedByLock'>) {
  const pending = new Map<number, NoteAutosave>();
  /** The password lock as this page last heard: on, off, or not known yet (null), which counts as on. */
  let lockOn: boolean | null = null;

  /** Deletes every draft on disk, the lock being on, and counts them for the app to say as it opens. */
  const deleteDrafts = () => {
    const deleted = drafts.clear();
    if (deleted > 0) drafts.deletedByLock.add(deleted);
  };

  return {
    /** The controller for `postId`. `serverNote` is used only when the post has no work pending. */
    acquire(postId: number, serverNote: string, save: NoteAutosaveOptions['save']): NoteAutosave {
      const working = pending.get(postId);
      if (working) return working;

      const kept = drafts.get(postId);
      if (kept?.text === serverNote) drafts.remove(postId); // the server has it after all
      const note = createNoteAutosave({
        initial: serverNote,
        unsaved: kept?.text,
        save,
        // Asked at each write: the lock can go on while the note waits for its Retry. Then no copy stays on disk.
        persist: {
          write: (text) => (lockOn === false ? drafts.set(postId, text) : drafts.remove(postId)),
          clear: () => drafts.remove(postId),
        },
      });
      const remember = () => {
        const status = note.getStatus();
        if (status === 'saving' || status === 'error') pending.set(postId, note);
        else if (pending.get(postId) === note) pending.delete(postId);
      };
      note.subscribe(remember);
      remember();
      return note;
    },
    /**
     * The password lock is `on` (or not known yet: null). Once it is known to be on, every draft on disk is deleted, and
     * counted. The notes waiting for a Retry keep their text in memory.
     */
    lockIs(on: boolean | null): void {
      lockOn = on;
      if (on === true) deleteDrafts();
    },
    /**
     * This page turned the lock on, once Settings had said that it deletes the drafts kept here: they go, uncounted,
     * and so does the count (kept by the status read after it, here or in another tab), so that this browser is not
     * told a second time. Whatever is written after it, while the page still thinks the lock off, is counted again.
     */
    turnedOnHere(): void {
      drafts.clear();
      drafts.deletedByLock.drop();
    },
    /**
     * Whether a note's text is in this page's memory only: its save failed or is still on its way (or waiting to go),
     * and the lock is on or not known yet, so nothing of it is on disk. A reload would lose it (A14b).
     */
    unsavedInMemory: (): boolean => lockOn !== false && pending.size > 0,
    /**
     * The dashboard locked (A14): every note still being saved, or waiting for a Retry, is dropped with its text. A
     * save still on its way changes nothing when it ends, and no draft of it is kept. No draft stays on disk either,
     * one kept from a failure before the lock went on included: counted, as this can be how a browser first hears of
     * the lock (a LOCKED answer, before its status says on).
     */
    clear(): void {
      for (const note of pending.values()) note.forget();
      pending.clear();
      deleteDrafts();
    },
  };
}

/** The app's note sessions. */
export const noteSessions = createNoteSessions(noteDrafts);
