import { isLockedError } from '../api/client.ts';

/** How long typing must pause before the note is saved. */
export const NOTE_SAVE_DELAY_MS = 600;

/** `idle`: nothing has been saved yet. `saving`: changes are waiting or on their way. `error`: the last save failed. */
export type NoteStatus = 'idle' | 'saving' | 'saved' | 'error';

export type NoteAutosaveOptions = {
  /** The note as the server has it: the last text it confirmed, never an optimistic copy of one it has not. */
  initial: string;
  /**
   * A draft that was kept from an earlier failed save. The field starts with it, as unsaved (`error`), so
   * it can be retried. Ignored when it is the same as `initial`.
   */
  unsaved?: string;
  /**
   * Stores the note, and rejects if it could not be stored. `unloading` is set when the page is being left,
   * so the request should be one that survives that (`fetch` with `keepalive`).
   */
  save: (note: string, options: { unloading: boolean }) => Promise<unknown>;
  /**
   * Keeps a draft somewhere that outlives the page (see noteDrafts.ts). Called when a save fails, as the
   * text changes while a draft is kept, and when the page is being left; `clear` when the server has the text.
   * It must not be relied on: a failure in either is ignored.
   */
  persist?: { write: (text: string) => void; clear: () => void };
  delayMs?: number;
};

/**
 * The saving half of a note field, without any screen in it. It follows the text as it is typed and
 * stores it:
 *  - after the typing has paused for `delayMs`, or at once on `flush()` (blur, closing, leaving the page);
 *  - never when the text is what the server already has;
 *  - one request at a time, so the server cannot end up with an older text than the newest one sent;
 *  - after a failure the text is kept (in the field, and through `persist` on disk) and the status says so;
 *    the next change or `flush()` tries again, and a confirmed save removes the kept draft;
 *  - a save refused because the dashboard is locked keeps nothing on disk: the lock keeps the library from this
 *    browser (A14), and `forget()`, called as the page locks, drops the text from memory too.
 *
 * One instance belongs to one post: `save` is bound to that post, so a draft can only ever be stored on the
 * post it was typed for, however fast the screen moves on to another.
 */
export function createNoteAutosave({
  initial,
  unsaved,
  save,
  persist,
  delayMs = NOTE_SAVE_DELAY_MS,
}: NoteAutosaveOptions) {
  /** What the server holds, as far as it has confirmed. */
  let saved = initial;
  const restored = unsaved !== undefined && unsaved !== initial;
  /** What the field holds. */
  let draft = restored ? unsaved : initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The loop that sends drafts; set while a request is out. */
  let sending: Promise<void> | undefined;
  /** A request is out (or about to be): set before the first status update, which `sending` is not. */
  let busy = false;
  let failed = restored;
  let everSaved = false;
  /** A draft is kept on disk; while it is, it follows the text. */
  let kept = restored;
  /** The page is being left: the requests of this round are sent so that they outlive it. */
  let unloading = false;
  /** The dashboard locked: nothing more is sent or kept. */
  let forgotten = false;
  const listeners = new Set<() => void>();

  const statusNow = (): NoteStatus => {
    if (failed && draft !== saved && timer === undefined && !busy) return 'error';
    if (draft !== saved || timer !== undefined || busy) return 'saving';
    return everSaved ? 'saved' : 'idle';
  };
  let status: NoteStatus = statusNow();

  const update = () => {
    const next = statusNow();
    if (next === status) return;
    status = next;
    for (const listener of listeners) listener();
  };

  /** Brings the kept draft in line with the field: the text if it differs from the server's, nothing if not. */
  const keep = () => {
    if (forgotten) return;
    try {
      if (draft === saved) {
        if (kept) persist?.clear();
        kept = false;
      } else {
        persist?.write(draft);
        kept = true;
      }
    } catch {
      // Storage can be blocked or full; the draft then lives only as long as this page.
    }
  };

  /** Sends the draft until the server has it. Pauses while typing goes on (a timer is running): that timer saves next. */
  async function send(): Promise<void> {
    try {
      while (!forgotten && draft !== saved && timer === undefined) {
        const value = draft;
        update();
        try {
          await save(value, { unloading });
          if (forgotten) return;
          saved = value;
          everSaved = true;
          failed = false;
          if (kept) keep();
        } catch (err) {
          // The caller's own error reporting (a toast) has told the user; the text stays in the field, and on disk,
          // unless the dashboard is locked: then the page is about to forget it, and nothing of it goes on disk.
          failed = true;
          if (!isLockedError(err)) keep();
          return;
        }
      }
    } finally {
      busy = false;
      sending = undefined;
      // Leaving the page can be called off (a prompt, another handler): then saving goes on as before.
      unloading = false;
      update();
    }
  }

  function pump(): Promise<void> {
    if (forgotten) return Promise.resolve();
    if (sending) return sending;
    if (draft === saved) {
      unloading = false;
      update();
      return Promise.resolve();
    }
    busy = true;
    sending = send();
    return sending;
  }

  const fire = () => {
    timer = undefined;
    void pump();
  };

  return {
    /** The field's text changed. */
    change(value: string): void {
      if (forgotten) return;
      draft = value;
      clearTimeout(timer);
      timer = undefined;
      // Typed back to what the server has: nothing to wait for (if a request is out, the loop in `send`
      // sends this text when it lands).
      if (value !== saved) timer = setTimeout(fire, delayMs);
      if (kept) keep();
      update();
    },
    /** Saves now whatever has not been saved. Resolves when the server has it, or the attempt has failed. */
    flush(options: { unloading?: boolean } = {}): Promise<void> {
      if (options.unloading) {
        unloading = true;
        // The page may be gone before the request is answered: write the draft first.
        if (draft !== saved) keep();
      }
      clearTimeout(timer);
      timer = undefined;
      return pump();
    },
    /** What the field holds (the kept draft when it started from one). */
    getDraft: (): string => draft,
    getStatus: (): NoteStatus => status,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * The dashboard locked (A14): the text and the server's note are dropped, no save is sent or retried, and nothing
     * is kept on disk. A save on its way changes nothing when it ends. The controller is of no use after this.
     */
    forget(): void {
      forgotten = true;
      clearTimeout(timer);
      timer = undefined;
      draft = '';
      saved = '';
      listeners.clear();
    },
  };
}

export type NoteAutosave = ReturnType<typeof createNoteAutosave>;
