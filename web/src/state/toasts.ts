export type ToastKind = 'info' | 'error' | 'notice';

/** A link in a toast, to a page of the app ("Open" → `/p/<id>`). */
export type ToastAction = { label: string; to: string };

export type Toast = { id: number; kind: ToastKind; message: string; action?: ToastAction };

/** A toast with a link stays long enough to reach for it. */
const WITH_ACTION_MS = 10_000;
/**
 * How long each kind stays on screen. An error is something to read, so it stays a little longer. A notice tells of
 * something that happened while the person was away (the lock deleted notes), as the app is still opening: it stays
 * as long as a toast with a link.
 */
const SHOWN_MS: Record<ToastKind, number> = { info: 4_000, error: 6_000, notice: WITH_ACTION_MS };

/** The newest this many toasts are kept; a burst of failures does not cover the page. */
const MAX_SHOWN = 4;

/**
 * Short messages that appear for a few seconds and go away by themselves. The store lives outside React so
 * that code with no component around it (the query client's mutation error handler) can raise a toast;
 * `ToastViewport` draws it with `useSyncExternalStore`.
 *
 * Showing the same message again, while it is still up, restarts its time rather than stacking a copy: five
 * failed requests in a row to a stopped server make one toast, not five.
 *
 * A toast is held while the pointer rests on it or focus is in it (`hold`, `release`): it is often the only word that an
 * edit was put back, so it must not go while it is being read, or take its Dismiss button away from under the pointer.
 */
export function createToasts(options: { shownMs?: Record<ToastKind, number>; max?: number } = {}) {
  const shownMs = options.shownMs ?? SHOWN_MS;
  const max = options.max ?? MAX_SHOWN;
  let list: readonly Toast[] = [];
  let nextId = 1;
  const listeners = new Set<() => void>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  // How many things hold each toast up (the pointer, focus): it has no timer while any does.
  const holds = new Map<number, number>();

  const change = (next: readonly Toast[]) => {
    list = next;
    for (const listener of listeners) listener();
  };
  const stopTimer = (id: number) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };
  const startTimer = (toast: Toast) => {
    stopTimer(toast.id);
    // A held toast stays; `release` starts its time afresh. So a repeat of the message does not end it either.
    if (holds.has(toast.id)) return;
    const timer = setTimeout(() => dismiss(toast.id), toast.action ? Math.max(WITH_ACTION_MS, shownMs[toast.kind]) : shownMs[toast.kind]);
    // A toast that is still showing must not keep a process alive (a test run, say): browsers return a plain
    // number here, Node a Timeout that can be let go of.
    if (typeof timer === 'object') timer.unref();
    timers.set(toast.id, timer);
  };

  function dismiss(id: number): void {
    stopTimer(id);
    holds.delete(id);
    if (list.some((toast) => toast.id === id)) change(list.filter((toast) => toast.id !== id));
  }

  function show(kind: ToastKind, message: string, action?: ToastAction): number {
    const same = list.find((toast) => toast.kind === kind && toast.message === message);
    if (same) {
      startTimer(same);
      return same.id;
    }
    const toast: Toast = { id: nextId++, kind, message, ...(action && { action }) };
    const all = [...list, toast];
    for (const pushedOut of all.slice(0, Math.max(0, all.length - max))) {
      stopTimer(pushedOut.id);
      holds.delete(pushedOut.id);
    }
    change(all.slice(-max));
    startTimer(toast);
    return toast.id;
  }

  return {
    /** A confirmation, with a link to follow when `action` is given. Returns the toast's id, for `dismiss`. */
    info: (message: string, action?: ToastAction) => show('info', message, action),
    /** Something went wrong. */
    error: (message: string) => show('error', message),
    /** Neither a confirmation nor an error: something that happened, which the person should know (A14b). */
    notice: (message: string) => show('notice', message),
    dismiss,
    /** Keeps a toast up (the pointer is on it, or focus is in it) until each hold is released. */
    hold(id: number): void {
      if (!list.some((toast) => toast.id === id)) return;
      holds.set(id, (holds.get(id) ?? 0) + 1);
      stopTimer(id);
    },
    /** Lets go of one hold; when none is left the toast gets its full time again, from now. */
    release(id: number): void {
      const held = holds.get(id);
      if (held === undefined) return;
      if (held > 1) {
        holds.set(id, held - 1);
        return;
      }
      holds.delete(id);
      const toast = list.find((t) => t.id === id);
      if (toast) startTimer(toast);
    },
    /** Every toast goes at once: the dashboard locked, and nothing it said stays in the page (A14). */
    clear(): void {
      for (const id of [...timers.keys()]) stopTimer(id);
      holds.clear();
      if (list.length > 0) change([]);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The toasts on screen, oldest first. The same array until something changes. */
    getSnapshot: (): readonly Toast[] => list,
  };
}

export type Toasts = ReturnType<typeof createToasts>;

/** The app's toasts. */
export const toasts: Toasts = createToasts();
