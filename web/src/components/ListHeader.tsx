import { useEffect } from 'react';
import type { ReactNode, RefObject } from 'react';
import { HEADER_HEIGHT } from '../lib/listMetrics.ts';
import type { SelectionState } from '../state/selection.ts';
import { COLUMNS, SHOW_CHIPS, SHOW_DATE } from './ListRow.tsx';

type ListHeaderProps = {
  /** Whether none, some or all of the matching posts are ticked. */
  state: SelectionState;
  /** How many posts match; unknown while the first window loads. */
  total: number | undefined;
  onToggleAll: () => void;
  /** The "select all" checkbox, so the list can put keyboard focus back on it. */
  checkbox: RefObject<HTMLInputElement | null>;
  /** The header cannot be used (the list below is out of date). Set on the header itself: a wrapper would stop it sticking. */
  inert?: boolean;
  /** Shown in place of the column names while posts are ticked (the bulk bar). The header does not change height. */
  bar?: ReactNode;
};

const label = 'truncate text-[11px] font-semibold uppercase tracking-wider text-muted';

/**
 * The top of the list: the "select all" checkbox over the row checkboxes, and the column names. While posts
 * are ticked the names give way to the bulk bar in the same space, so the rows below never shift.
 * Ticking the box selects every post the query matches (not only the loaded ones); it is half-ticked when
 * only some are, and ticking it again then selects all.
 *
 * On a phone (below `md`) the column names are hidden, and with them the header, until posts are ticked: it then
 * comes back to hold the bulk bar (the virtualizer is told, see listMetrics).
 */
export function ListHeader({ state, total, onToggleAll, checkbox, inert, bar }: ListHeaderProps) {
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = state === 'some';
  }, [checkbox, state]);

  return (
    <div
      inert={inert}
      className={`sticky top-0 z-20 grid items-center gap-3 border-b border-line ps-3 pe-3 ${COLUMNS} ${
        bar ? 'bg-[color-mix(in_oklab,var(--accent)_14%,var(--surface))]' : 'bg-surface max-md:hidden'
      }`}
      style={{ height: HEADER_HEIGHT }}
    >
      {/* On a phone the hit area reaches over the header's padding, as the rows' boxes do (see ListRow). */}
      <label className="grid cursor-pointer place-items-center self-stretch max-md:-mx-3 max-md:px-3">
        <input
          ref={checkbox}
          type="checkbox"
          checked={state === 'all'}
          disabled={total === undefined || total === 0}
          onChange={onToggleAll}
          aria-label={total === undefined ? 'Select all posts' : `Select all ${total.toLocaleString()} posts`}
          className="size-4 cursor-pointer accent-accent disabled:cursor-default"
        />
      </label>
      {bar ?? (
        <>
          <span aria-hidden />
          <span aria-hidden className={label}>
            Account
          </span>
          <span aria-hidden className={label}>
            Caption
          </span>
          <span aria-hidden className={`${SHOW_CHIPS} ${label}`}>
            Labels / folders
          </span>
          <span aria-hidden className={`${SHOW_DATE} ${label}`}>
            Saved
          </span>
        </>
      )}
    </div>
  );
}
