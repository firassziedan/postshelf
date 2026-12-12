import { useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { LABEL_COLORS } from '../../../shared/types.ts';

const NAMES: Record<(typeof LABEL_COLORS)[number], string> = {
  '#ef4444': 'Red',
  '#f97316': 'Orange',
  '#f59e0b': 'Amber',
  '#22c55e': 'Green',
  '#14b8a6': 'Teal',
  '#3b82f6': 'Blue',
  '#8b5cf6': 'Violet',
  '#ec4899': 'Pink',
};

type ColorSwatchesProps = {
  value: string;
  onChange: (color: string) => void;
};

/**
 * The eight label colors as a row of round swatches (one choice; arrow keys move between them). On a touch screen they
 * are larger and set out as two rows of four, 44 px from one to the next, so a tap lands on the color meant; eight in
 * one row would not fit the drawer at that size.
 */
export function ColorSwatches({ value, onChange }: ColorSwatchesProps) {
  const group = useRef<HTMLDivElement>(null);
  const selected = Math.max(0, LABEL_COLORS.findIndex((c) => c === value));

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (selected + step + LABEL_COLORS.length) % LABEL_COLORS.length;
    onChange(LABEL_COLORS[next]);
    group.current?.querySelectorAll<HTMLElement>('[role=radio]')[next]?.focus();
  };

  return (
    <div ref={group} role="radiogroup" aria-label="Color" onKeyDown={onKeyDown} className="flex flex-wrap gap-1.5 pointer-coarse:grid pointer-coarse:w-max pointer-coarse:grid-cols-4 pointer-coarse:gap-3">
      {LABEL_COLORS.map((color, i) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={color === value}
          aria-label={NAMES[color]}
          title={NAMES[color]}
          // Only the chosen swatch is a tab stop; the arrow keys move within the group.
          tabIndex={i === selected ? 0 : -1}
          onClick={() => onChange(color)}
          style={{ backgroundColor: color }}
          className="size-5 rounded-full ring-offset-2 ring-offset-surface hover:scale-110 aria-checked:ring-2 aria-checked:ring-fg motion-safe:transition-transform pointer-coarse:size-8"
        />
      ))}
    </div>
  );
}
