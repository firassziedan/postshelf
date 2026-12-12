import { useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react';
import type { Ref } from 'react';
import { captionDirection } from '../../../shared/textDirection.ts';
import { api } from '../api/client.ts';
import { useUpdatePost } from '../api/hooks.ts';
import type { NoteStatus } from '../state/noteAutosave.ts';
import { noteSessions } from '../state/noteSessions.ts';
import { CheckIcon } from './icons.tsx';

const STATUS_TEXT: Record<NoteStatus, string> = { idle: '', saving: 'Saving…', saved: 'Saved', error: 'Not saved' };

/** What a viewer's keys can do with the note: triage's `N` goes there to type. */
export type NoteFieldHandle = { focus(): void };

type NoteFieldProps = {
  postId: number;
  /** The note as the server has it. Read once: render this component with `key={postId}`, one per post. */
  initial: string;
  /** Lets a key move the keyboard into the note (see NoteFieldHandle). */
  handle?: Ref<NoteFieldHandle>;
};

/**
 * A post's private note. It saves as you type (600 ms after you stop), when the field loses focus, and when
 * it goes away (the popup closes, another post opens) or the page is left, so nothing typed is lost.
 * The saving itself is a controller (noteAutosave.ts) taken from `noteSessions`: it is bound to `postId`,
 * which keeps a draft from ever landing on a different post, and it outlives this field, so a note whose
 * save failed is still there, as unsaved text with a Retry, the next time the post is opened (even after a
 * reload, from the draft kept in the browser, while the password lock is off).
 */
export function NoteField({ postId, initial, handle }: NoteFieldProps) {
  const { mutateAsync } = useUpdatePost();
  const [autosave] = useState(() =>
    noteSessions.acquire(
      postId,
      initial,
      // A failure raises the error toast (see queryClient.ts); the field keeps the text and offers a retry.
      (note, { unloading }) =>
        unloading
          ? // The page is closing: skip the screen's bookkeeping and send a request the browser will finish.
            api.patch(`/api/posts/${postId}`, { note }, { keepalive: true })
          : mutateAsync({ postId, note }),
    ),
  );
  // The controller's text: what was typed, or the draft that was kept when a save failed.
  const [text, setText] = useState(() => autosave.getDraft());
  // The same read on the server (a test renders the details there), where the status is the controller's first.
  const status = useSyncExternalStore(autosave.subscribe, autosave.getStatus, autosave.getStatus);
  const id = useId();
  // Focused with the caret after what is written, ready to add to it (scrolled into view by the focus).
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(
    handle,
    () => ({
      focus() {
        const el = field.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      },
    }),
    [],
  );

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    // Leaving the page sends what is unsaved, in a request the browser finishes. While its text would be in memory
    // only (the lock on), the page has asked first (main.tsx).
    const onUnload = () => void autosave.flush({ unloading: true });
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      mounted.current = false;
      // The field going away is how the popup closing, Escape and moving to another post all end. React's
      // development checks also run this cleanup and set the effect up again at once, which is not leaving:
      // by the end of the task the field is mounted again, and a draft that is waiting for a Retry stays put.
      queueMicrotask(() => {
        if (!mounted.current) void autosave.flush();
      });
    };
  }, [autosave]);

  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
          Note
        </label>
        <div className="flex items-center gap-2 text-xs">
          <span role="status" className={status === 'error' ? 'text-danger' : 'text-muted'}>
            {status === 'saved' && <CheckIcon className="me-0.5 inline size-3 align-[-2px]" strokeWidth={2.5} />}
            {STATUS_TEXT[status]}
          </span>
          {status === 'error' && (
            <button
              type="button"
              onClick={() => void autosave.flush()}
              className="rounded px-1 text-accent underline underline-offset-2 hover:bg-raised"
            >
              Retry
            </button>
          )}
        </div>
      </div>
      <textarea
        ref={field}
        id={id}
        dir={captionDirection(text)}
        rows={6}
        value={text}
        // The viewers' N comes here (see NoteFieldHandle).
        aria-keyshortcuts="N"
        placeholder="Write a note. It saves as you type."
        onChange={(e) => {
          setText(e.target.value);
          autosave.change(e.target.value);
        }}
        onBlur={() => void autosave.flush()}
        className="block min-h-28 w-full resize-y rounded-xl border border-line bg-canvas ps-3 pe-3 py-2 text-sm leading-relaxed text-fg placeholder:text-muted hover:border-muted/50 focus:border-accent"
      />
    </section>
  );
}
