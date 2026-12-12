import { useEffect, useRef } from 'react';
import type { Figure } from '../lib/importCopy.ts';
import { AlertIcon, XIcon } from './icons.tsx';

// The small parts the import page's cards are made of.

export const card = 'rounded-2xl border border-line bg-surface shadow-sm';

export const solidButton =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-accent ps-3.5 pe-3.5 py-2 text-sm font-semibold text-on-accent shadow-pop hover:brightness-110 disabled:opacity-60 disabled:hover:brightness-100';
export const outlineButton =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-line bg-surface ps-3.5 pe-3.5 py-2 text-sm font-medium text-fg hover:bg-raised disabled:opacity-60 disabled:hover:bg-surface';

/** A turning ring, for work that has no measure. Still when the viewer asks for less motion. */
export function Spinner() {
  return (
    <span
      aria-hidden
      className="inline-block size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
    />
  );
}

/** A failure, in red, in the server's own words. It is announced when it appears. */
export function ErrorBox({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-danger/50 bg-danger/10 ps-4 pe-2 py-3 text-sm">
      <AlertIcon className="mt-0.5 size-4 text-danger" />
      <p dir="auto" className="min-w-0 flex-1 wrap-anywhere">
        <span className="sr-only">Error: </span>
        {message}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

/** One counted thing: the number large, in a column of its own so the rows line up, and what it counts. */
export function FigureRow({ figure, tone = 'plain', small = false }: { figure: Figure; tone?: 'plain' | 'accent' | 'warning'; small?: boolean }) {
  const none = figure.amount === '0';
  const color = none ? 'text-muted' : tone === 'accent' ? 'text-accent' : tone === 'warning' ? 'text-warning' : 'text-fg';
  return (
    <li className={`flex items-baseline gap-4 ps-5 pe-5 ${small ? 'py-1.5' : 'py-2.5'}`}>
      <span dir="ltr" className={`w-28 shrink-0 text-end font-semibold tabular-nums ${small ? 'text-base' : 'text-2xl'} ${color}`}>
        {figure.amount}
      </span>
      <span className={`min-w-0 ${small ? 'text-xs text-muted' : 'text-sm'}`}>{figure.label}</span>
    </li>
  );
}

/**
 * A ref for the heading of a card that has just taken the place of another, so the keyboard and screen
 * reader follow the page to it (the button that was pressed is gone). The heading is focusable by script only.
 */
export function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return ref;
}
