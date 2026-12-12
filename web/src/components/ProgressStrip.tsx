import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { LibraryQuery } from '../../../shared/types.ts';
import { postsWindowOptions, useCounts } from '../api/hooks.ts';
import { downloadedSummary } from '../lib/downloadCopy.ts';

/** "0%" for none, "<1%" for a sliver, otherwise the nearest whole percent (so it only reads 100% when done). */
function percentLabel(watched: number, total: number): string {
  if (total === 0 || watched === 0) return '0%';
  if (watched === total) return '100%';
  const pct = (watched / total) * 100;
  return pct < 1 ? '<1%' : `${Math.min(99, Math.round(pct))}%`;
}

/**
 * How much of the whole library has been watched (and how much is downloaded), as a sentence and a thin bar, and how
 * many posts match the current view.
 *
 * The row must fit a phone, or the whole library page pans sideways: the sentence gives way (it is cut short with an
 * ellipsis, never wider than the row), the downloads part is left out below `md` (the Downloaded view's count and
 * Settings say it), and on the narrowest phones the bar goes so the two texts keep the row.
 */
export function ProgressStrip({ query }: { query: LibraryQuery }) {
  const counts = useCounts().data;
  // The window the grid shows first, so this costs no request of its own. (Not `usePostsWindow`: the grid's
  // use of it refetches lists after a query change, and that must run after every observer has moved on.)
  const matching = useQuery({ ...postsWindowOptions(query, 0), placeholderData: keepPreviousData }).data?.total;
  const share = counts && counts.total > 0 ? (counts.watched / counts.total) * 100 : 0;
  const downloaded = counts ? downloadedSummary(counts.downloaded, counts.downloadedBytes) : '';

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface/60 ps-4 pe-4 py-2 text-xs text-muted md:ps-5 md:pe-5">
      <span className="min-w-0 truncate tabular-nums">
        {counts ? (
          <>
            {`${counts.watched.toLocaleString()} of ${counts.total.toLocaleString()} watched · ${percentLabel(counts.watched, counts.total)}`}
            {downloaded !== '' && <span className="max-md:hidden">{` · ${downloaded}`}</span>}
          </>
        ) : (
          'Loading…'
        )}
      </span>
      <div
        role="progressbar"
        aria-label="Watched"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share)}
        className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-raised max-[23rem]:hidden"
      >
        <div className="h-full rounded-full bg-linear-to-r from-brand-from to-brand-to motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${share}%` }} />
      </div>
      <span className="whitespace-nowrap font-medium tabular-nums text-fg/80">
        {matching === undefined ? '' : `${matching.toLocaleString()} ${matching === 1 ? 'post' : 'posts'}`}
      </span>
    </div>
  );
}
