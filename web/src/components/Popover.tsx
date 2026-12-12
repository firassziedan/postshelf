import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { tabbable } from '../lib/focusable.ts';

type PopoverProps = {
  /** The button (or other element) the popover opens from; it is placed next to it. */
  anchor: RefObject<HTMLElement | null>;
  /** Asked for when the user clicks elsewhere, presses Escape, tabs out, or scrolls or resizes the page. */
  onClose: () => void;
  /** Names the popover for screen readers. */
  label: string;
  /** Which edge of the anchor the popover lines up with. */
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
};

const GAP = 6;
const MARGIN = 8;

type Place = { left: number; maxHeight: number } & ({ top: number } | { bottom: number });

/**
 * A floating panel next to its anchor. It is drawn on the page itself (not inside the anchor's parents), so
 * the scrolling and clipped areas the anchor sits in, such as the grid and its tiles, cannot cut it off.
 * It opens below the anchor, or above when there is more room there, and never leaves the window.
 * Clicks inside it do not reach the elements it was opened from (a tile's link, a clickable row).
 */
export function Popover({ anchor, onClose, label, align = 'start', className = '', children }: PopoverProps) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Place>();
  const close = useEffectEvent(onClose);

  useLayoutEffect(() => {
    const from = anchor.current;
    const el = box.current;
    if (!from || !el) return;
    const rect = from.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - GAP - MARGIN;
    const above = rect.top - GAP - MARGIN;
    const up = el.offsetHeight > below && above > below;
    const left = align === 'end' ? rect.right - el.offsetWidth : rect.left;
    setPlace({
      left: Math.max(MARGIN, Math.min(left, window.innerWidth - el.offsetWidth - MARGIN)),
      maxHeight: up ? above : below,
      // Opening upwards pins the bottom edge, so the panel grows away from the anchor if its content grows.
      ...(up ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
    });
  }, [anchor, align]);

  // Focus moves in once the placement has been committed: until then the box is `visibility: hidden`,
  // which cannot take focus. It goes to the first thing Tab can reach (the box itself when there is none),
  // so the keyboard works without a click first.
  const placed = place !== undefined;
  useEffect(() => {
    if (placed) (tabbable(box.current)[0] ?? box.current)?.focus({ preventScroll: true });
  }, [placed]);

  // However the popover goes away, focus that was inside it goes back to its anchor (not to the page top).
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      if (el?.contains(document.activeElement)) anchor.current?.focus({ preventScroll: true });
    };
  }, [anchor]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      // A press on the anchor is left to the anchor, which toggles the popover itself.
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // Tells other Escape handlers (the post popup behind this) that it has been used.
      close();
      anchor.current?.focus();
    };
    const onScroll = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor]);

  const style: CSSProperties = place ?? { top: 0, left: 0, visibility: 'hidden' };
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Tab goes round inside the popover (it sits at the end of the page, so it would leave it for the browser).
        if (e.key !== 'Tab') return;
        const items = tabbable(box.current);
        const active = document.activeElement;
        const edge = e.shiftKey ? items[0] : items[items.length - 1];
        if (items.length === 0 || active === edge || (e.shiftKey && active === box.current)) {
          e.preventDefault();
          (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
        }
      }}
      onBlur={(e) => {
        const to = e.relatedTarget;
        if (to instanceof Node && !box.current?.contains(to) && !anchor.current?.contains(to)) close();
      }}
      style={style}
      className={`fixed z-50 w-max min-w-52 max-w-80 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 text-sm text-fg shadow-float outline-none motion-safe:animate-popup-in ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}
