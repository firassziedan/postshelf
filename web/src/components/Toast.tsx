import { useSyncExternalStore } from 'react';
import type { FocusEvent } from 'react';
import { Link } from 'react-router';
import { toasts } from '../state/toasts.ts';
import type { Toast, ToastKind, Toasts } from '../state/toasts.ts';
import { XIcon } from './icons.tsx';

/** Raise a toast from a component: `const toast = useToast(); toast.info('Updated 3 posts')`. */
export const useToast = (): Pick<typeof toasts, 'info' | 'error'> => toasts;

/** The dot before the message: green for a confirmation, red for an error, and neutral for a notice. */
const DOT: Record<ToastKind, string> = { info: 'bg-success', error: 'bg-danger', notice: 'bg-muted' };

type FocusMove = Pick<FocusEvent<HTMLElement>, 'currentTarget' | 'relatedTarget'>;

/** Whether focus came from (or went to) somewhere outside the toast, rather than between its link and its button. */
const crossesEdge = (e: FocusMove) => !e.currentTarget.contains(e.relatedTarget);

/**
 * The handlers that keep a toast up while it is being used: the pointer on it (a hover, or a finger on a touch screen)
 * is one hold, focus inside it is another, and its time starts again only when both have let go.
 */
export function holdWhileUsed(store: Pick<Toasts, 'hold' | 'release'>, id: number) {
  return {
    onPointerEnter: () => store.hold(id),
    onPointerLeave: () => store.release(id),
    onFocus: (e: FocusMove) => {
      if (crossesEdge(e)) store.hold(id);
    },
    onBlur: (e: FocusMove) => {
      if (crossesEdge(e)) store.release(id);
    },
  };
}

function ToastItem({ toast }: { toast: Toast }) {
  const error = toast.kind === 'error';
  return (
    <div
      {...holdWhileUsed(toasts, toast.id)}
      className={`pointer-events-auto flex w-full items-start gap-2.5 rounded-xl border bg-surface/95 ps-3.5 pe-1.5 py-2.5 text-sm text-fg shadow-float backdrop-blur-xl motion-safe:animate-toast-in ${
        error ? 'border-danger/60' : 'border-line'
      }`}
    >
      <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[toast.kind]}`} />
      <p dir="auto" className="min-w-0 flex-1 wrap-anywhere">
        {error && <span className="sr-only">Error: </span>}
        {toast.message}
      </p>
      {toast.action && (
        <Link
          to={toast.action.to}
          onClick={() => toasts.dismiss(toast.id)}
          className="shrink-0 rounded px-1.5 py-0.5 text-accent underline underline-offset-2 hover:bg-raised"
        >
          {toast.action.label}
        </Link>
      )}
      <button
        type="button"
        onClick={() => toasts.dismiss(toast.id)}
        aria-label="Dismiss"
        className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg tap-target"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * The toasts on screen, stacked at the bottom end of the window (on a phone above the home bar and clear of the notch,
 * and above the popup's or Triage's thumb bar while one is on screen, so a toast never covers Prev, Watched or Next:
 * the bar is 1 px of border, 0.5rem, a 44 px row and the home bar's inset or 0.5rem). The live region is always in the page
 * (screen readers only announce changes to a region they already know), and it announces politely: a toast
 * never interrupts what is being read.
 */
export function ToastViewport() {
  const list = useSyncExternalStore(toasts.subscribe, toasts.getSnapshot, toasts.getSnapshot);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed bottom-4 end-4 z-60 flex w-80 max-w-[calc(100vw-2rem)] flex-col items-end gap-2 max-md:bottom-[calc(1rem+env(safe-area-inset-bottom))] max-md:ltr:right-[calc(1rem+env(safe-area-inset-right))] max-md:rtl:left-[calc(1rem+env(safe-area-inset-left))] max-md:[body:has([data-thumb-bar])_&]:bottom-[calc(4rem+1px+max(0.5rem,env(safe-area-inset-bottom)))]"
    >
      {list.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
