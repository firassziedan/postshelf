import { memo } from 'react';
import { Link } from 'react-router';
import type { Folder, Label, PostCard } from '../../../shared/types.ts';
import { savedDateLabel } from '../lib/dates.ts';
import { postLink } from '../lib/libraryLink.ts';
import { placeholderGradient } from '../lib/placeholder.ts';
import { ROW_HEIGHT } from '../lib/listMetrics.ts';
import { POST_KIND } from '../lib/postKind.ts';
import { Caption } from './Caption.tsx';
import { BanIcon, CheckIcon, FolderIcon, KindIcon, LockIcon, NoteIcon } from './icons.tsx';
import { Thumbnail } from './Thumbnail.tsx';

/**
 * The columns of every row and of the header above them: checkbox, thumbnail, account, caption, [labels and
 * folders], [saved date], status. The optional ones appear as the list gets wider (the list's own width,
 * not the window's, so a panel beside it makes the same room as a smaller window would). The cells that
 * come and go are `hidden md:@xl:block`-style, which keeps the template and the cells in step.
 *
 * Below `md` (a phone) a row has four columns: checkbox, thumbnail, the account over its caption (one cell), status.
 */
export const COLUMNS =
  'grid-cols-[1.25rem_2rem_minmax(0,1fr)_auto] ' +
  'md:grid-cols-[1.25rem_2rem_minmax(0,7rem)_minmax(0,1fr)_4.5rem] ' +
  'md:@xl:grid-cols-[1.25rem_2rem_minmax(0,9rem)_minmax(0,1fr)_6rem_4.5rem] ' +
  'md:@4xl:grid-cols-[1.25rem_2rem_minmax(0,11rem)_minmax(0,1fr)_minmax(0,14rem)_6rem_4.5rem]';

export const SHOW_DATE = 'hidden md:@xl:block';
export const SHOW_CHIPS = 'hidden md:@4xl:flex';

/** The account and caption cells: one stacked cell below `md`, two grid cells (it is `display: contents`) from there up. */
const TEXT_CELL = 'flex min-w-0 flex-col md:contents';

/** The chips beyond this many collapse into "+N". */
const MAX_CHIPS = 2;

const chip =
  'inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-line bg-surface py-1 ps-2 pe-2 text-[11px] font-medium leading-none';

/** The post's labels, then its folders, as small chips. */
function Chips({ post, labels, folders }: { post: PostCard; labels: ReadonlyMap<number, Label>; folders: ReadonlyMap<number, Folder> }) {
  const all = [
    ...post.labelIds.flatMap((id) => labels.get(id) ?? []).map((l) => ({
      key: `l${l.id}`,
      name: l.name,
      lead: <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: l.color }} />,
    })),
    ...post.folderIds.flatMap((id) => folders.get(id) ?? []).map((f) => ({
      key: `f${f.id}`,
      name: f.name,
      lead: f.emoji ? <span aria-hidden>{f.emoji}</span> : <FolderIcon className="size-3 text-muted" />,
    })),
  ];
  const more = all.slice(MAX_CHIPS);
  return (
    <div className={`${SHOW_CHIPS} min-w-0 items-center gap-1 overflow-hidden`}>
      {all.slice(0, MAX_CHIPS).map(({ key, name, lead }) => (
        <span key={key} className={chip} title={name}>
          {lead}
          <bdi dir="auto" className="min-w-0 truncate">
            {name}
          </bdi>
        </span>
      ))}
      {more.length > 0 && (
        <span className="shrink-0 text-[11px] text-muted" title={more.map((c) => c.name).join(', ')}>
          +{more.length}
        </span>
      )}
    </div>
  );
}

type ListRowProps = {
  post: PostCard;
  /** Where the row sits in the list (px from its top). */
  top: number;
  /** How tall it is (px): see listMetrics. */
  height?: number;
  selected: boolean;
  /** The library's search string; opening a post keeps it, so closing the post returns to the same view. */
  search: string;
  labels: ReadonlyMap<number, Label>;
  folders: ReadonlyMap<number, Folder>;
  /**
   * The post's place in the list (its item index), so a shift-click can tick the posts between it and the last one;
   * a row shown on its own has none (null), and its box ticks only itself.
   */
  index?: number;
  /** The checkbox was clicked: `range` when Shift was held, to tick or untick from the last box clicked to this one. */
  onToggleSelected: (id: number, index: number | null, range: boolean) => void;
  onToggleWatched: (post: PostCard) => void;
  /** Mark a watched post as such, to tell it from the unwatched ones around it; off in the Watched view (see PostTile). */
  dimWatched?: boolean;
};

/** The checkbox acts in its onClick, which carries Shift (see the row); this keeps React's controlled input quiet. */
const ignoreChange = () => {};

const rowBase = `group absolute inset-x-0 top-0 grid items-center gap-3 border-b border-line/70 ps-3 pe-3 text-sm ${COLUMNS}`;

/** A post that has not loaded yet. */
export function ListRowSkeleton({ top, height = ROW_HEIGHT }: { top: number; height?: number }) {
  return (
    <div aria-hidden className={rowBase} style={{ height, transform: `translateY(${top}px)` }}>
      <span />
      <span className="h-14 w-8 rounded-md bg-raised motion-safe:animate-pulse" />
      <div className={`${TEXT_CELL} gap-2`}>
        <span className="h-3 w-4/5 rounded bg-raised motion-safe:animate-pulse" />
        <span className="h-3 w-3/5 rounded bg-raised motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

/**
 * One post in the list: a checkbox, its thumbnail (its kind in the owner's colors until it has one), account,
 * caption, labels and folders, saved date, and a watched toggle (on a phone the account and two lines of caption
 * stack in one cell, and the labels, folders and date are left out). Clicking the row anywhere else opens the post:
 * the account name is the link, stretched over the whole row, and the checkbox and the toggle sit above it.
 */
export const ListRow = memo(function ListRow({
  post,
  top,
  height = ROW_HEIGHT,
  selected,
  search,
  labels,
  folders,
  index,
  onToggleSelected,
  onToggleWatched,
  dimWatched = true,
}: ListRowProps) {
  const owner = post.ownerUsername;
  const kind = POST_KIND[post.kind];
  const saved = new Date(post.savedAt * 1000);
  // A watched post's thumbnail fades back; its text stays readable (AA): the account turns muted, like the caption,
  // rather than see-through.
  const watchedLook = post.watched && dimWatched;
  const about = [
    kind.name,
    post.isPrivate === true ? 'private account' : null,
    post.igStatus === 'unavailable' ? 'not available on Instagram' : null,
  ]
    .filter((part) => part !== null)
    .join(', ');

  return (
    <div
      role="listitem"
      className={`${rowBase} ${selected ? 'bg-accent/10' : 'hover:bg-raised/50'} focus-within:bg-raised/50`}
      style={{ height, transform: `translateY(${top}px)` }}
    >
      {/* On a phone the box's hit area reaches out over the row's padding to the thumbnail (44 px wide), so a tap a little
          off does not open the post; the box is drawn where it was. A shift-click selects no text on the way. */}
      <label
        className="relative z-10 grid cursor-pointer select-none place-items-center self-stretch max-md:-mx-3 max-md:px-3"
        onMouseDown={(e) => {
          if (e.shiftKey) e.preventDefault();
        }}
      >
        <input
          type="checkbox"
          checked={selected}
          // The click, not the change: a click is a MouseEvent in every browser, so it says whether Shift was held (a
          // Space press on the box arrives as a click too).
          onClick={(e) => onToggleSelected(post.id, index ?? null, e.shiftKey)}
          onChange={ignoreChange}
          aria-label={`Select post by ${owner ? `@${owner}` : 'unknown account'}`}
          className="size-4 cursor-pointer accent-accent"
        />
      </label>

      <span
        role="img"
        aria-label={about}
        title={about}
        className={`relative grid h-14 w-8 place-items-center overflow-hidden rounded-md text-white/90 ring-1 ring-fg/8 ${watchedLook ? 'opacity-55' : ''}`}
        style={{ backgroundImage: placeholderGradient(owner) }}
      >
        <KindIcon kind={post.kind} className="size-3.5" />
        <Thumbnail post={post} className="absolute inset-0 size-full object-cover" />
        {post.isPrivate === true && (
          <span aria-hidden className="absolute end-0.5 bottom-0.5 grid size-3.5 place-items-center rounded-sm bg-black/60">
            <LockIcon className="size-2.5" strokeWidth={2.5} />
          </span>
        )}
        {post.igStatus === 'unavailable' && (
          <span aria-hidden className="absolute inset-x-0 bottom-0 grid h-4 place-items-center bg-black/70 text-white">
            <BanIcon className="size-3" strokeWidth={2.25} />
          </span>
        )}
      </span>

      <div className={TEXT_CELL}>
        <Link
          to={postLink(post, search)}
          className={`min-w-0 truncate font-semibold outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent ${watchedLook ? 'text-muted' : ''}`}
        >
          {owner ? <bdi>@{owner}</bdi> : <span className="font-normal italic text-muted">unknown account</span>}
        </Link>

        {post.captionPreview !== '' ? (
          <Caption text={post.captionPreview} className="line-clamp-1 max-md:line-clamp-2 text-muted" />
        ) : (
          <span />
        )}
      </div>

      <Chips post={post} labels={labels} folders={folders} />

      <time dateTime={saved.toISOString()} className={`${SHOW_DATE} whitespace-nowrap text-xs tabular-nums text-muted`}>
        {savedDateLabel(post.savedAt)}
      </time>

      <div className="flex items-center justify-end gap-1.5">
        {post.hasNote && (
          <span role="img" aria-label="Has a note" title="Has a note" className="text-muted">
            <NoteIcon className="size-3.5" />
          </span>
        )}
        {post.removed && (
          <span role="img" aria-label="Removed from Instagram" title="Removed from Instagram" className="text-danger">
            <BanIcon className="size-3.5" />
          </span>
        )}
        <button
          type="button"
          onClick={() => onToggleWatched(post)}
          aria-pressed={post.watched}
          aria-label="Watched"
          title={post.watched ? 'Mark as not watched' : 'Mark as watched'}
          className="relative z-10 grid size-7 place-items-center rounded-full border border-line text-muted hover:border-success hover:text-success aria-pressed:border-success aria-pressed:bg-success aria-pressed:text-canvas tap-target"
        >
          <CheckIcon className="size-3.5" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
});
