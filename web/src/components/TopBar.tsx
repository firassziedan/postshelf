import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import type { LibraryQuery } from '../../../shared/types.ts';
import { triageLink } from '../lib/libraryLink.ts';
import type { TriageEntry } from '../lib/libraryLink.ts';
import { isSearchKey, typesText } from '../lib/searchKey.ts';
import { isShutOut } from '../lib/shutOut.ts';
import type { Layout } from '../state/useLayout.ts';
import { useIsPhone } from '../state/useIsPhone.ts';
import { ActiveFilters, DisplayOptions, FilterPanel, displayChanged, displaySummary, fieldClass, filterCount } from './FilterPanel.tsx';
import type { SetQuery } from './FilterPanel.tsx';
import { FiltersSheet } from './FiltersSheet.tsx';
import { Popover } from './Popover.tsx';
import { GridIcon, ListIcon, PlayIcon, SearchIcon, SlidersIcon, SortIcon, XIcon } from './icons.tsx';

const LAYOUTS: { value: Layout; name: string; Icon: typeof GridIcon }[] = [
  { value: 'grid', name: 'Grid', Icon: GridIcon },
  { value: 'list', name: 'List', Icon: ListIcon },
];
const SEARCH_DELAY_MS = 250;

/**
 * The text in the search box, and the search in the URL that follows it a moment after typing stops.
 * A search is one Back-button step however long it took to type: the first change of a new search adds a
 * history entry, later changes while a search is in the URL replace it. Changes made elsewhere (Back, a
 * hashtag link, Clear all) are shown in the box.
 */
function useSearchBox(committed: string, setQuery: SetQuery) {
  const [text, setText] = useState(committed);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inUrl = useRef(committed);
  // The newest setter, so a change that waits for the timer is merged into the query as it is by then.
  const latestSetQuery = useRef(setQuery);
  useEffect(() => {
    latestSetQuery.current = setQuery;
  });

  useEffect(() => {
    if (committed === inUrl.current) return;
    inUrl.current = committed;
    clearTimeout(timer.current);
    setText(committed);
  }, [committed]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = (value: string) => {
    clearTimeout(timer.current);
    const q = value.trim();
    const replace = inUrl.current !== '';
    inUrl.current = q;
    latestSetQuery.current({ q }, { replace });
  };
  return {
    text,
    onChange: (value: string) => {
      setText(value);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => commit(value), SEARCH_DELAY_MS);
    },
    /** Searches now, without waiting for typing to stop. */
    commit,
    clear: () => {
      setText('');
      commit('');
    },
    /** Empties the box and drops a search still waiting to be made, without changing the URL (Clear all does that). */
    reset: () => {
      clearTimeout(timer.current);
      inUrl.current = '';
      setText('');
    },
  };
}

/** Whether a key went to something the user types in (a checkbox is not one: see typesText). */
const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  typesText({ tagName: target.tagName, type: target.getAttribute('type') ?? undefined, isContentEditable: target.isContentEditable });

/**
 * "/" puts the keyboard in the search box, its text selected so typing replaces it (see isSearchKey): after closing a
 * post the focus is on a tile deep in the grid, and the sidebar comes before the box in Tab order.
 */
function useSearchShortcut(input: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const box = input.current;
      if (
        !box ||
        !isSearchKey({
          key: e.key,
          code: e.code,
          repeat: e.repeat,
          isComposing: e.isComposing,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          defaultPrevented: e.defaultPrevented,
          targetIsEditable: isEditable(e.target),
          // Any dialog: taking the focus out of a picker or popover would close it (it closes as focus leaves).
          dialogOpen: document.querySelector('[role="dialog"]') !== null,
          shutOut: isShutOut(box),
        })
      )
        return;
      e.preventDefault(); // Or the "/" would be typed into the box it now has.
      box.focus();
      box.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [input]);
}

/** A button in the bar that opens a popover (or the sheet); tinted while what it opens is in effect. */
const barButton = (on: boolean) =>
  `inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-sm font-medium max-md:px-2.5 ${
    on
      ? 'border-accent/40 bg-accent/12 text-accent aria-expanded:bg-accent/20'
      : 'border-line bg-canvas text-muted hover:border-muted/40 hover:text-fg aria-expanded:bg-raised aria-expanded:text-fg'
  }`;

/**
 * ▶ Triage: the list on screen, one post at a time (a folder or label opens as a list to work through). In the bar it
 * is the icon alone below `lg`, so the row fits beside the sidebar; `full` keeps the word at every width (the sheet).
 */
function TriageLink({ query, full = false, className = '' }: { query: LibraryQuery; full?: boolean; className?: string }) {
  return (
    <Link
      to={triageLink(query)}
      state={{ fromLibrary: true } satisfies TriageEntry}
      title="Work through this list one post at a time, by keyboard"
      className={`pressable inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-linear-to-br from-brand-from to-brand-to px-3 text-sm font-semibold text-white shadow-pop hover:brightness-110 ${full ? '' : 'tap-target'} ${className}`}
    >
      <PlayIcon className="size-3.5" />
      <span className={full ? '' : 'max-lg:sr-only'}>Triage</span>
    </Link>
  );
}

/** What the Filters sheet holds on a phone: the filters, the sort and grouping (no room for them in the bar), and Triage. */
export function SheetFilters({ query, setQuery }: { query: LibraryQuery; setQuery: SetQuery }) {
  return (
    <>
      <FilterPanel query={query} setQuery={setQuery} />
      <DisplayOptions query={query} setQuery={setQuery} />
      <div>
        <TriageLink query={query} full className="h-11 w-full" />
      </div>
    </>
  );
}

type TopBarProps = {
  query: LibraryQuery;
  setQuery: SetQuery;
  layout: Layout;
  onLayoutChange: (layout: Layout) => void;
  /** Takes every filter off, the search included (Clear all). */
  onClearFilters: () => void;
};

/**
 * The library's bar, one row at every width: the search, Filters (the kinds, accounts and saved dates; see
 * {@link FilterPanel}) with how many are on, Sort & group, ▶ Triage and the grid/list switch. From `md` up Filters and
 * Sort & group open popovers; on a phone Filters opens a sheet from the bottom that holds the sort, the grouping and
 * Triage too. Under the row, every filter in effect is a chip that takes itself off ({@link ActiveFilters}).
 */
export function TopBar({ query, setQuery, layout, onLayoutChange, onClearFilters }: TopBarProps) {
  const search = useSearchBox(query.q, setQuery);
  const searchInput = useRef<HTMLInputElement>(null);
  useSearchShortcut(searchInput);
  const phone = useIsPhone();
  const [open, setOpen] = useState<'filters' | 'display' | null>(null);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const displayButton = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(null);
  const toggle = (which: 'filters' | 'display') => setOpen(open === which ? null : which);
  // A popover and the sheet belong to one width: crossing `md` (a tablet turned) closes whichever is open, rather
  // than opening the other in its place.
  useEffect(() => setOpen(null), [phone]);
  // On a phone the sort is in the sheet too, so the number counts it there.
  const count = filterCount(query, phone);
  const changed = displayChanged(query);
  const clearAll = () => {
    search.reset();
    onClearFilters();
  };

  return (
    <div>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1 md:min-w-28">
          <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input
            ref={searchInput}
            type="search"
            dir="auto"
            value={search.text}
            onChange={(e) => search.onChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search.commit(search.text)}
            placeholder={phone ? 'Search posts' : 'Search captions, @accounts, #hashtags…'}
            aria-label="Search saved posts"
            aria-keyshortcuts="/"
            autoComplete="off"
            spellCheck={false}
            className={`peer ${fieldClass} w-full bg-raised/50 ps-9 pe-9 [&::-webkit-search-cancel-button]:appearance-none`}
          />
          {/* The "/" shortcut, shown while the box is empty and has no focus; not on a touch screen, which has no keys. */}
          {search.text === '' && (
            <kbd
              aria-hidden
              className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 rounded border border-current/40 px-1 font-sans text-[10px] leading-4 text-muted opacity-70 peer-focus:hidden max-md:hidden pointer-coarse:hidden"
            >
              /
            </kbd>
          )}
          {search.text !== '' && (
            <button
              type="button"
              onClick={search.clear}
              aria-label="Clear search"
              className="absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-line hover:text-fg"
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </div>

        <button
          ref={filtersButton}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open === 'filters'}
          aria-label={count > 0 ? `Filters, ${count} active` : undefined}
          onClick={() => toggle('filters')}
          className={`${barButton(count > 0)} tap-target`}
        >
          <SlidersIcon className="size-4" />
          {/* On a phone the icon and the number say it, and the search keeps the room. */}
          <span className="max-md:sr-only">Filters</span>
          {count > 0 && (
            <span aria-hidden className="grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1.5 text-xs font-semibold tabular-nums text-on-accent">
              {count}
            </span>
          )}
        </button>

        <button
          ref={displayButton}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open === 'display'}
          aria-label={`Sort & group: ${displaySummary(query)}`}
          title={`Sort & group: ${displaySummary(query)}`}
          onClick={() => toggle('display')}
          className={`${barButton(changed)} tap-target max-md:hidden`}
        >
          <SortIcon className="size-4" />
          <span className="max-lg:hidden">Sort &amp; group</span>
        </button>

        <TriageLink query={query} className="max-md:hidden" />

        <div role="group" aria-label="Layout" className="flex h-9 shrink-0 gap-0.5 rounded-lg bg-raised/70 p-0.5">
          {LAYOUTS.map(({ value, name, Icon }) => (
            <button
              key={value}
              type="button"
              aria-pressed={layout === value}
              aria-label={name}
              title={name}
              onClick={() => onLayoutChange(value)}
              className="grid w-9 place-items-center rounded-md text-muted hover:text-fg max-md:w-8 aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-pop"
            >
              <Icon />
            </button>
          ))}
        </div>
      </div>

      {/* The search shows in its own box (with its own ✕), so it has no chip; Clear all takes it off too. */}
      <ActiveFilters query={query} setQuery={setQuery} onClearFilters={clearAll} afterLast={filtersButton} />

      {open === 'filters' && !phone && (
        <Popover anchor={filtersButton} onClose={close} label="Filters">
          <div className="w-72 p-2">
            <FilterPanel query={query} setQuery={setQuery} />
            {/* The way out, and the last stop for Tab: a date field takes Tab for its own parts, so it must not be last. */}
            <div className="mt-4 flex justify-end border-t border-line pt-3">
              {/* The popover gives the keyboard back to the Filters button as it closes. */}
              <button type="button" onClick={close} className="h-8 rounded-lg bg-raised px-3 text-sm font-medium text-fg hover:bg-line">
                Done
              </button>
            </div>
          </div>
        </Popover>
      )}
      {open === 'display' && !phone && (
        <Popover anchor={displayButton} onClose={close} label="Sort and group">
          <div className="w-60 p-2">
            <DisplayOptions query={query} setQuery={setQuery} />
          </div>
        </Popover>
      )}
      {open === 'filters' &&
        phone &&
        createPortal(
          <FiltersSheet opener={filtersButton} onClose={close}>
            <SheetFilters query={query} setQuery={setQuery} />
          </FiltersSheet>,
          document.body,
        )}
    </div>
  );
}
