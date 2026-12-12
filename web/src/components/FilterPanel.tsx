import { useId, useLayoutEffect, useRef } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { GROUPINGS, KINDS, SORTS } from '../../../shared/query.ts';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryGroup, LibraryQuery, LibrarySort, PostKind } from '../../../shared/types.ts';
import { useFolders, useLabels } from '../api/hooks.ts';
import { dateInputValue, endOfDay, startOfDay } from '../lib/dates.ts';
import { FolderIcon, KindIcon, LockIcon, XIcon } from './icons.tsx';
import { ProfileAvatar } from './ProfileAvatar.tsx';

const KIND_LABELS: Record<PostKind, string> = { reel: 'Reels', post: 'Posts', tv: 'IGTV' };
const SORT_LABELS: Record<LibrarySort, string> = {
  saved_desc: 'Newest saved',
  saved_asc: 'Oldest saved',
  owner_asc: 'Account A–Z',
};
/** The Group by choices (G1, G6), in the order the select lists them. */
const GROUP_LABELS: Record<LibraryGroup, string> = {
  none: 'None',
  saved_day: 'Saved: day',
  saved_week: 'Saved: week',
  saved_month: 'Saved: month',
  saved_year: 'Saved: year',
  posted_month: 'Posted: month',
  posted_year: 'Posted: year',
  account: 'Account',
  type: 'Type',
  watched: 'Watched',
  status: 'Status',
};
/** The account filter's three choices; posts whose privacy Instagram has not told yet match only Any. */
const PRIVACY: { value: boolean | null; name: string; chip: string }[] = [
  { value: null, name: 'Any', chip: '' },
  { value: true, name: 'Private', chip: 'Private accounts' },
  { value: false, name: 'Public', chip: 'Public accounts' },
];

export type SetQuery = (patch: Partial<LibraryQuery>, options?: { replace?: boolean }) => void;

export const fieldClass =
  'h-9 rounded-lg border border-line bg-canvas text-sm text-fg placeholder:text-muted hover:border-muted/40 focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent/20';

/** A pill that is on (`aria-pressed`) or off: the kinds. */
const pillClass =
  'inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-canvas px-3.5 text-sm font-medium text-muted hover:border-muted/40 hover:text-fg aria-pressed:border-accent/40 aria-pressed:bg-accent/12 aria-pressed:text-accent';

const sectionTitle = 'text-xs font-semibold text-muted';

/**
 * How many filters narrow the list: each kind ticked, the account filter and the saved-date range (one, whichever
 * ends are set, as its chip is one), plus a sort other than the default when `withSort` (on a phone, where the sort
 * sits in the Filters sheet too). The search, folder and labels are set elsewhere and not counted. A grouping is not a
 * filter either: it narrows nothing.
 */
export function filterCount(query: LibraryQuery, withSort: boolean): number {
  return (
    query.kinds.length +
    (query.isPrivate !== null ? 1 : 0) +
    (query.savedFrom !== null || query.savedTo !== null ? 1 : 0) +
    (withSort && query.sort !== DEFAULT_QUERY.sort ? 1 : 0)
  );
}

/** Whether the sort or the grouping differs from the default, so the Sort & group button can say so. */
export const displayChanged = (query: LibraryQuery): boolean =>
  query.sort !== DEFAULT_QUERY.sort || query.group !== DEFAULT_QUERY.group;

/** "newest saved, grouped by saved: month", what the Sort & group button says it is set to. */
export const displaySummary = (query: LibraryQuery): string =>
  SORT_LABELS[query.sort].toLowerCase() + (query.group === 'none' ? '' : `, grouped by ${GROUP_LABELS[query.group].toLowerCase()}`);

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** The saved-date range as a chip says it: "Saved Mar 3, 2025 – Apr 1, 2026", "Saved since …", "Saved until …". */
export function savedRangeLabel(from: number | null, to: number | null): string | null {
  if (from !== null && to !== null) return `Saved ${day(from)} – ${day(to)}`;
  if (from !== null) return `Saved since ${day(from)}`;
  if (to !== null) return `Saved until ${day(to)}`;
  return null;
}

type SectionProps = { title: string; role?: 'group' | 'radiogroup'; aside?: ReactNode; children: ReactNode };

/**
 * A titled group of controls in the filter panels, named by its title. On a touch screen it is spaced so that the 44 px
 * hit area of a button beside the title (Clear dates) does not reach over the controls under it.
 */
function Section({ title, role = 'group', aside, children }: SectionProps) {
  const id = useId();
  return (
    <div role={role} aria-labelledby={id} className="flex min-w-0 flex-col gap-2 pointer-coarse:gap-4">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <h3 id={id} className={sectionTitle}>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </div>
  );
}

type PanelProps = { query: LibraryQuery; setQuery: SetQuery };

/**
 * The filters that narrow the list: the kinds (any of them, none ticked is all), whose accounts (any, private or public),
 * and the saved-date range. A change applies at once. Shown in the Filters popover on desktop and the sheet on a phone.
 */
export function FilterPanel({ query, setQuery }: PanelProps) {
  const radioName = useId();
  const fromInput = useRef<HTMLInputElement>(null);
  const toggleKind = (kind: PostKind) =>
    setQuery({ kinds: query.kinds.includes(kind) ? query.kinds.filter((k) => k !== kind) : [...query.kinds, kind] });
  const from = dateInputValue(query.savedFrom);
  const to = dateInputValue(query.savedTo);
  const datesSet = query.savedFrom !== null || query.savedTo !== null;

  return (
    <div className="flex flex-col gap-5">
      <Section title="Type">
        <div className="flex flex-wrap gap-1.5">
          {KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={query.kinds.includes(kind)}
              onClick={() => toggleKind(kind)}
              className={`${pillClass} tap-target`}
            >
              <KindIcon kind={kind} className="size-3.5" />
              {KIND_LABELS[kind]}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Accounts" role="radiogroup">
        <div className="grid grid-cols-3 gap-0.5 rounded-lg bg-raised/70 p-0.5">
          {PRIVACY.map((option) => (
            <label key={option.name} className="min-w-0">
              <input
                type="radio"
                name={radioName}
                checked={query.isPrivate === option.value}
                onChange={() => setQuery({ isPrivate: option.value })}
                aria-label={option.value === null ? 'Any account' : `${option.name} accounts only`}
                className="peer sr-only"
              />
              <span className="flex h-8 cursor-pointer items-center justify-center gap-1 rounded-md text-sm font-medium text-muted hover:text-fg peer-checked:bg-surface peer-checked:text-fg peer-checked:shadow-pop peer-focus-visible:outline-2 peer-focus-visible:outline-accent pointer-coarse:h-11">
                {option.value === true && <LockIcon className="size-3.5" />}
                {option.name}
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section
        title="Saved between"
        aside={
          datesSet && (
            <button
              type="button"
              onClick={() => {
                setQuery({ savedFrom: null, savedTo: null });
                // The button goes away with the dates: keep the keyboard in the panel, on the first date.
                fromInput.current?.focus();
              }}
              className="rounded-md px-1.5 text-xs font-medium text-accent hover:bg-accent/10 tap-target"
            >
              Clear dates
            </button>
          )
        }
      >
        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
            From
            <input
              ref={fromInput}
              type="date"
              aria-label="Saved from"
              value={from}
              max={to || undefined}
              onChange={(e) => setQuery({ savedFrom: startOfDay(e.target.value) })}
              className={`${fieldClass} w-full min-w-0 ps-2 pe-1.5`}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
            To
            <input
              type="date"
              aria-label="Saved to"
              value={to}
              min={from || undefined}
              onChange={(e) => setQuery({ savedTo: endOfDay(e.target.value) })}
              className={`${fieldClass} w-full min-w-0 ps-2 pe-1.5`}
            />
          </label>
        </div>
      </Section>
    </div>
  );
}

/** How the list is ordered and grouped. Shown in the Sort & group popover on desktop and the sheet on a phone. */
export function DisplayOptions({ query, setQuery }: PanelProps) {
  return (
    <div className="flex flex-col gap-5">
      <Section title="Sort by">
        <select
          aria-label="Sort"
          value={query.sort}
          onChange={(e) => setQuery({ sort: SORTS.find((s) => s === e.target.value) ?? query.sort })}
          className={`${fieldClass} w-full ps-2.5 pe-2`}
        >
          {SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {SORT_LABELS[sort]}
            </option>
          ))}
        </select>
      </Section>
      <Section title="Group by">
        <select
          aria-label="Group by"
          value={query.group}
          onChange={(e) => setQuery({ group: GROUPINGS.find((g) => g === e.target.value) ?? query.group })}
          className={`${fieldClass} w-full ps-2.5 pe-2`}
        >
          {GROUPINGS.map((group) => (
            <option key={group} value={group}>
              {GROUP_LABELS[group]}
            </option>
          ))}
        </select>
      </Section>
    </div>
  );
}

/** A filter that is in effect, with a ✕ that takes it off. */
function FilterChip({ lead, name, onClear }: { lead: ReactNode; name: string; onClear: () => void }) {
  return (
    <li className="inline-flex h-8 max-w-64 items-center gap-1.5 rounded-full border border-accent/30 bg-accent/12 ps-2.5 pe-1 text-sm font-medium text-accent">
      {lead}
      <bdi dir="auto" className="min-w-0 truncate">
        {name}
      </bdi>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Remove filter ${name}`}
        className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-accent/20 tap-target"
      >
        <XIcon className="size-3.5" />
      </button>
    </li>
  );
}

type ActiveFiltersProps = PanelProps & {
  onClearFilters: () => void;
  /** Where the keyboard goes once the last chip is gone (the Filters button). */
  afterLast: RefObject<HTMLElement | null>;
};

/**
 * Every filter in effect as a chip with its own ✕ (the kinds, the accounts, the saved dates, the folder and the
 * labels), then Clear all. Under the top bar, so what narrows the list is always in sight; nothing when nothing does.
 * A folder or label shows by its id until its name has loaded (or when it no longer exists), so Clear all is there
 * whenever the list is filtered. Taking a chip off moves the keyboard to the next one (the one before, at the end),
 * and to `afterLast` once none is left, rather than letting it fall to the top of the page.
 */
export function ActiveFilters({ query, setQuery, onClearFilters, afterLast }: ActiveFiltersProps) {
  const folders = useFolders().data;
  const labelList = useLabels().data;
  const list = useRef<HTMLUListElement>(null);
  // The position of the ✕ (or Clear all) that was pressed, until the chip it took off has gone.
  const refocusAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (refocusAt.current === null) return;
    const active = document.activeElement;
    // Still there (the list has not changed yet): wait for the render that takes it away.
    if (active !== null && active !== document.body && list.current?.contains(active)) return;
    const at = refocusAt.current;
    refocusAt.current = null;
    // Focus that moved somewhere else meanwhile is left there.
    if (active !== null && active !== document.body) return;
    const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
    // The last button is Clear all: with only it left, no chip is.
    (buttons.length > 1 ? buttons[Math.min(at, buttons.length - 2)] : afterLast.current)?.focus();
  });
  const remember = (event: MouseEvent<HTMLElement>) => {
    const pressed = event.target instanceof Element ? event.target.closest('button') : null;
    if (pressed) refocusAt.current = Array.from(list.current?.querySelectorAll('button') ?? []).indexOf(pressed);
  };

  const folder = query.folderId === null ? null : (folders?.find((f) => f.id === query.folderId) ?? { id: query.folderId, name: 'Folder', emoji: null });
  const labels = query.labelIds.map((id) => labelList?.find((l) => l.id === id) ?? { id, name: 'Label', color: 'currentColor' });
  const privacy = PRIVACY.find((p) => p.value === query.isPrivate && p.value !== null);
  const dates = savedRangeLabel(query.savedFrom, query.savedTo);
  if (query.kinds.length === 0 && !privacy && !dates && !folder && labels.length === 0 && query.owner === null) return null;

  return (
    <div className="pt-2" onClickCapture={remember}>
      {/* Clear all is the list's last item, so it follows the chips on their line instead of starting one of its own. */}
      <ul ref={list} aria-label="Filters in effect" className="flex min-w-0 flex-wrap items-center gap-1.5">
        {query.owner !== null && (
          <FilterChip
            lead={<ProfileAvatar username={query.owner} className="size-4 text-[9px]" />}
            name={`@${query.owner}`}
            onClear={() => setQuery({ owner: null })}
          />
        )}
        {query.kinds.map((kind) => (
          <FilterChip
            key={kind}
            lead={<KindIcon kind={kind} className="size-3.5" />}
            name={KIND_LABELS[kind]}
            onClear={() => setQuery({ kinds: query.kinds.filter((k) => k !== kind) })}
          />
        ))}
        {privacy && <FilterChip lead={<LockIcon className="size-3.5" />} name={privacy.chip} onClear={() => setQuery({ isPrivate: null })} />}
        {dates && <FilterChip lead={null} name={dates} onClear={() => setQuery({ savedFrom: null, savedTo: null })} />}
        {folder && (
          <FilterChip
            lead={folder.emoji ? <span aria-hidden>{folder.emoji}</span> : <FolderIcon className="size-3.5" />}
            name={folder.name}
            onClear={() => setQuery({ folderId: null })}
          />
        )}
        {labels.map((label) => (
          <FilterChip
            key={label.id}
            lead={<span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />}
            name={label.name}
            onClear={() => setQuery({ labelIds: query.labelIds.filter((id) => id !== label.id) })}
          />
        ))}
        <li>
          <button type="button" onClick={onClearFilters} className="h-8 rounded-lg px-2.5 text-sm font-medium text-muted hover:bg-raised hover:text-fg tap-target">
            Clear all
          </button>
        </li>
      </ul>
    </div>
  );
}
