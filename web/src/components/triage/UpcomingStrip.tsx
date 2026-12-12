import { useQuery } from '@tanstack/react-query';
import type { LibraryQuery, PostCard } from '../../../../shared/types.ts';
import { PAGE_SIZE, postsWindowOptions } from '../../api/hooks.ts';
import { placeholderGradient } from '../../lib/placeholder.ts';
import { Thumbnail } from '../Thumbnail.tsx';
import { CheckIcon } from '../icons.tsx';

/** How many posts after the one shown the strip shows. */
export const UPCOMING = 8;

type UpcomingStripProps = {
  query: LibraryQuery;
  /** The list's snapshot, which triage walks. */
  ids: readonly number[];
  /** The place in `ids` of the first post after the one shown. */
  from: number;
  /** A post was clicked: show it. */
  onJump: (postId: number) => void;
};

/** One post of the strip: its thumbnail over the owner's colors, or the colors alone until it has one. */
function Upcoming({ card, number, onJump }: { card: PostCard; number: number; onJump: () => void }) {
  const owner = card.ownerUsername ? `@${card.ownerUsername}` : 'unknown account';
  return (
    <button
      type="button"
      onClick={onJump}
      aria-label={`Post ${number.toLocaleString()}, ${owner}${card.watched ? ', watched' : ''}`}
      title={card.captionPreview === '' ? owner : `${owner} — ${card.captionPreview}`}
      className="relative block aspect-[9/16] h-24 overflow-hidden rounded-lg text-white ring-1 ring-fg/8 hover:ring-2 hover:ring-accent focus-visible:outline-offset-2"
      style={{ backgroundImage: placeholderGradient(card.ownerUsername) }}
    >
      <Thumbnail post={card} className={`absolute inset-0 size-full object-cover ${card.watched ? 'opacity-40' : ''}`} />
      {card.watched && (
        <span aria-hidden className="absolute end-1 top-1 grid size-4 place-items-center rounded-full bg-emerald-400 text-emerald-950">
          <CheckIcon className="size-2.5" strokeWidth={3} />
        </span>
      )}
      <span aria-hidden className="absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/80 to-transparent ps-1 pe-1 pb-0.5 pt-3 text-start text-[10px] font-medium">
        <bdi>{owner}</bdi>
      </span>
    </button>
  );
}

/**
 * The next posts of the list after the one shown, up to eight, as thumbnails (or the owner's colors where there is no
 * thumbnail yet), in a row: a click shows that post. The cards come from the list's windows, the same slices of the
 * snapshot the library's grid uses, so a post marked watched, or given its thumbnail, shows so here at once. At the end
 * of the list it says so.
 */
export function UpcomingStrip({ query, ids, from, onJump }: UpcomingStripProps) {
  const upcoming = ids.slice(from, from + UPCOMING);
  // Eight posts are never in more than two windows of 200.
  const firstPage = Math.floor(from / PAGE_SIZE);
  const lastPage = Math.floor((from + Math.max(upcoming.length - 1, 0)) / PAGE_SIZE);
  const first = useQuery({ ...postsWindowOptions(query, firstPage), enabled: upcoming.length > 0 });
  const second = useQuery({ ...postsWindowOptions(query, lastPage), enabled: lastPage !== firstPage });
  // By id: a window that came back short (a post the server no longer has) is shifted.
  const cards = new Map([...(first.data?.items ?? []), ...(second.data?.items ?? [])].map((card) => [card.id, card]));

  return (
    <nav aria-label="Up next" className="flex shrink-0 items-center gap-3 border-t border-line bg-surface ps-3 pe-3 py-2">
      <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted">Up next</span>
      {upcoming.length === 0 ? (
        <p className="flex h-24 items-center text-sm text-muted">That's the last post in this view.</p>
      ) : (
        <ol className="flex min-w-0 gap-2 overflow-x-auto py-0.5">
          {upcoming.map((id, i) => {
            const card = cards.get(id);
            return (
              <li key={id} className="shrink-0">
                {card ? (
                  <Upcoming card={card} number={from + i + 1} onJump={() => onJump(id)} />
                ) : (
                  <div aria-hidden className="aspect-[9/16] h-24 rounded-md bg-raised motion-safe:animate-pulse" />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}
