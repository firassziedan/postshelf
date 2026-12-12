import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { BulkSelector } from '../../../shared/types.ts';
import { Popover } from './Popover.tsx';
import { CheckIcon } from './icons.tsx';

export type PickerProps = {
  /** The button the picker opens from. */
  anchor: RefObject<HTMLElement | null>;
  /** The posts to change (one-by-one mode). */
  postIds: number[];
  /** What the post has now, so the picker can tick it (one-by-one mode, for a single post). */
  current?: readonly number[];
  /**
   * Bulk mode: change everything this selects instead of `postIds`, in one request (`useBulk`). Build it with
   * `toSelector(selection, query)` when the user acts. Rows are then plain buttons, not ticks.
   */
  selector?: BulkSelector;
  /** Bulk mode only: whether choosing a row adds it to the posts or removes it from them. */
  bulkMode?: 'add' | 'remove';
  /**
   * The picker is finished: one-by-one mode, when it is dismissed; bulk mode, when the change has been made
   * (with how many posts it changed), or on dismissal (without).
   */
  onDone: (result?: { affected: number }) => void;
};

type PickerItem = { id: number; name: string; lead: ReactNode };

type PickerPopoverProps = {
  anchor: RefObject<HTMLElement | null>;
  /** Names the popover for screen readers. */
  label: string;
  items: PickerItem[];
  /** Ids to show ticked; leave out when the picker only applies a change (bulk). */
  ticked?: ReadonlySet<number>;
  /** Text for an empty list. */
  empty: string;
  /**
   * Rows can't be picked while a change is being applied. They stay in the tab order (`aria-disabled`, not
   * `disabled`): a row that is focused when it becomes disabled would drop keyboard focus to the page top.
   */
  busy?: boolean;
  onPick: (id: number) => void;
  onClose: () => void;
  /** The "New…" entry: the button's text, and the form that replaces it (call `done` to put the button back). */
  create?: { prompt: string; form: (done: () => void) => ReactNode };
};

/**
 * The pieces the label and folder pickers share: a list of choices, ticked or not, and an inline "New…" form. On a touch
 * screen every row is 44 px tall (M4), as in the tile's menu that opens them.
 */
export function PickerPopover({ anchor, label, items, ticked, empty, busy, onPick, onClose, create }: PickerPopoverProps) {
  const [creating, setCreating] = useState(false);
  // When the form closes (saved, cancelled, Escape) the "New…" button is back: keep keyboard focus on it.
  const createButton = useRef<HTMLButtonElement>(null);
  const wasCreating = useRef(false);
  useEffect(() => {
    if (wasCreating.current && !creating) createButton.current?.focus();
    wasCreating.current = creating;
  }, [creating]);
  return (
    <Popover anchor={anchor} onClose={onClose} label={label}>
      <ul className="max-h-64 overflow-y-auto">
        {items.length === 0 && <li className="ps-2 pe-2 py-1.5 text-muted">{empty}</li>}
        {items.map((item) => {
          const on = ticked?.has(item.id);
          return (
            <li key={item.id}>
              <button
                type="button"
                role={ticked ? 'checkbox' : undefined}
                aria-checked={ticked ? on : undefined}
                aria-disabled={busy || undefined}
                onClick={() => !busy && onPick(item.id)}
                className="flex w-full items-center gap-2 rounded-lg ps-2 pe-2 py-1.5 text-start hover:bg-raised aria-disabled:opacity-60 aria-disabled:hover:bg-transparent pointer-coarse:min-h-11"
              >
                {ticked && (
                  <CheckIcon className={`size-3.5 ${on ? 'text-accent' : 'text-transparent'}`} strokeWidth={2.5} />
                )}
                {item.lead}
                <bdi dir="auto" className="min-w-0 flex-1 truncate">
                  {item.name}
                </bdi>
              </button>
            </li>
          );
        })}
      </ul>
      {create && (
        <div className="mt-1 border-t border-line pt-1">
          {creating ? (
            create.form(() => setCreating(false))
          ) : (
            <button
              ref={createButton}
              type="button"
              onClick={() => setCreating(true)}
              className="w-full rounded-lg ps-2 pe-2 py-1.5 text-start text-muted hover:bg-raised hover:text-fg pointer-coarse:min-h-11"
            >
              {create.prompt}
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}
