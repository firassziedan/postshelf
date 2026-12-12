import type { ReactNode } from 'react';
import type { LibraryQuery } from '../../../shared/types.ts';
import { emptyCopy } from '../lib/emptyCopy.ts';
import { AlertIcon, CircleCheckIcon, InboxIcon, SearchIcon } from './icons.tsx';

// What the grid and the list say when there is nothing to show: they lay out posts differently, not messages.

const primaryButton = 'rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent shadow-pop hover:brightness-110';
const secondaryButton = 'rounded-lg border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-raised';

function Message({ icon, title, detail, children }: { icon: ReactNode; title: string; detail: ReactNode; children?: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center motion-safe:animate-toast-in">
      <span className="mb-1 grid size-14 place-items-center rounded-2xl bg-accent/10 text-accent ring-1 ring-accent/20">{icon}</span>
      <p className="text-lg font-semibold tracking-tight">{title}</p>
      <p className="max-w-sm text-sm leading-relaxed text-muted">{detail}</p>
      {children}
    </div>
  );
}

type EmptyProps = {
  query: LibraryQuery;
  /** Whether anything besides the view and sort is filtering the list; the message then offers to clear it. */
  filtered: boolean;
  onClearFilters: () => void;
  /** Looks in every post with the same search and filters (the view is All); given while the view narrows the list. */
  onShowAll?: () => void;
};

/**
 * The query matches no post. A search or filter that finds nothing names the view and echoes the search, and, while
 * the view narrows the list, offers first to look in all posts with the search kept (what was typed stays), then to
 * clear the filters.
 */
export function EmptyLibrary({ query, filtered, onClearFilters, onShowAll }: EmptyProps) {
  const copy = emptyCopy(query, filtered);
  const showAll = onShowAll && copy.showAll;
  return (
    <Message
      icon={
        filtered ? (
          <SearchIcon className="size-6" />
        ) : query.view === 'unwatched' ? (
          <CircleCheckIcon className="size-6" />
        ) : (
          <InboxIcon className="size-6" />
        )
      }
      title={copy.title}
      detail={
        <>
          {copy.lead}
          {copy.search !== null && (
            <>
              “<bdi dir="auto">{copy.search}</bdi>”
            </>
          )}
          {copy.tail}
        </>
      }
    >
      {filtered && (
        <div className="flex flex-wrap justify-center gap-2">
          {showAll && (
            <button type="button" onClick={onShowAll} className={primaryButton}>
              {showAll}
            </button>
          )}
          <button type="button" onClick={onClearFilters} className={showAll ? secondaryButton : primaryButton}>
            Clear filters
          </button>
        </div>
      )}
    </Message>
  );
}

/** The first window of the library could not be loaded. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Message icon={<AlertIcon className="size-6" />} title="Could not load your posts" detail={message}>
      <button type="button" onClick={onRetry} className={primaryButton}>
        Try again
      </button>
    </Message>
  );
}

/** A later window could not be loaded: a banner over the bottom of the page, with a retry. */
/** `raised`: the grid's bulk bar is at the bottom of the page, so the banner sits above it. */
export function WindowsFailed({ onRetry, raised = false }: { onRetry: () => void; raised?: boolean }) {
  return (
    <div role="alert" className={`fixed inset-x-0 ${raised ? 'bottom-24' : 'bottom-4'} z-10 mx-auto flex w-fit items-center gap-3 rounded-xl border border-line bg-surface ps-4 pe-2 py-2 text-sm shadow-float`}>
      Some posts could not be loaded.
      <button type="button" onClick={onRetry} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent">
        Retry
      </button>
    </div>
  );
}
