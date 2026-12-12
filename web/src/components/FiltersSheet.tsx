import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { tabbable } from '../lib/focusable.ts';
import { XIcon } from './icons.tsx';

type FiltersSheetProps = {
  /** The Filters button: keyboard focus goes back to it when the sheet closes. */
  opener: RefObject<HTMLElement | null>;
  /** Asked for on the ✕, Escape, a tap on the backdrop, or the page growing to `md` (where Filters opens a popover instead). */
  onClose: () => void;
  children: ReactNode;
};

/** Tailwind's `md`: from this width the top bar's Filters button opens a popover, not this sheet. */
const WIDE = '(width >= 48rem)';

/** Where the focus is when Tab is pressed with the sheet open. */
export type FocusPlace = 'sheet' | 'page' | 'elsewhere';

/**
 * Where Tab (or Shift+Tab) should move focus to keep it inside the sheet, or null to let the browser move it.
 * `items` are the sheet's tabbable controls in order and `active` the focused element. Focus that fell to the page
 * (`page`: the focused control went away, e.g. "Clear dates") comes back to the first control
 * (Shift+Tab: the last); at either end of the sheet it wraps round. Focus `elsewhere` is in a picker the sheet
 * opened (drawn on the page), which keeps its own Tab, so it is left alone.
 */
export function tabTarget<T>(items: readonly T[], active: T | null, place: FocusPlace, shift: boolean, sheet: T): T | null {
  if (place === 'elsewhere') return null;
  if (items.length === 0) return sheet;
  const wrapTo = (shift ? items[items.length - 1] : items[0]) as T;
  if (place === 'page') return wrapTo;
  const edge = shift ? items[0] : items[items.length - 1];
  return active === edge || (shift && active === sheet) ? wrapTo : null;
}

/**
 * The top bar's filters on a phone (below `md`), with the sort, grouping and Triage, in a sheet from the bottom of the
 * screen. It is modal: a dimmed backdrop (tapping it closes the sheet), Tab stays inside, Escape closes it, and focus
 * goes back to the Filters button. A change applies at once, so there is nothing to confirm. The caller draws it on
 * `document.body`.
 */
export function FiltersSheet({ opener, onClose, children }: FiltersSheetProps) {
  const titleId = useId();
  const sheet = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    // On the window, not the sheet, so Tab is still kept in when focus has fallen out of the sheet to the page.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Tab' && sheet.current) {
        const active = document.activeElement;
        const place = sheet.current.contains(active) ? 'sheet' : active === null || active === document.body ? 'page' : 'elsewhere';
        const to = tabTarget<Element>(tabbable(sheet.current), active, place, e.shiftKey, sheet.current);
        if (to) {
          e.preventDefault();
          (to as HTMLElement).focus();
        }
      }
    };
    const wide = window.matchMedia(WIDE);
    const onWide = () => wide.matches && close();
    window.addEventListener('keydown', onKeyDown);
    wide.addEventListener('change', onWide);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      wide.removeEventListener('change', onWide);
    };
  }, []);

  // However the sheet goes away, focus that was inside it (or fell to the page when the backdrop was tapped) goes
  // back to the Filters button. Focus the user put somewhere else meanwhile is left there.
  useLayoutEffect(() => {
    const el = sheet.current;
    return () => {
      const active = document.activeElement;
      if (active === null || active === document.body || el?.contains(active)) opener.current?.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
      <div aria-hidden className="absolute inset-0 bg-black/55 backdrop-blur-xs motion-safe:animate-scrim-in" onClick={onClose} />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-3xl border-t border-line bg-surface shadow-float pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-fg shadow-2xl shadow-black/40 outline-none motion-safe:animate-popup-in"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id={titleId} className="text-base font-semibold">
            Filters
          </h2>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="grid size-9 place-items-center rounded-full bg-raised/70 text-muted hover:bg-raised hover:text-fg tap-target"
          >
            <XIcon className="size-4" />
          </button>
        </div>
        {/* The sections stacked, set apart by hairlines: the filters, the sort and grouping, then Triage. */}
        <div className="flex flex-col gap-5 [&>*+*]:border-t [&>*+*]:border-line [&>*+*]:pt-5">{children}</div>
      </div>
    </div>
  );
}
