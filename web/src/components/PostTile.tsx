import { memo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Link } from 'react-router';
import type { Label, PostCard } from '../../../shared/types.ts';
import { postLink } from '../lib/libraryLink.ts';
import { placeholderGradient } from '../lib/placeholder.ts';
import { POST_KIND } from '../lib/postKind.ts';
import { tileClick } from '../lib/tileClick.ts';
import { Caption } from './Caption.tsx';
import { TileDownloadAction, TileDownloadBadge, TileDownloadMenuItem } from './DownloadButton.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { LabelPicker } from './LabelPicker.tsx';
import { Popover } from './Popover.tsx';
import { CheckIcon, FolderIcon, KindIcon, LockIcon, MoreIcon, NoteIcon, TagIcon } from './icons.tsx';
import { Thumbnail } from './Thumbnail.tsx';

const MAX_DOTS = 5;

/** What a screen reader hears for a tile's label dots, which only show colour: "Labels: Recipes, Travel". */
export const labelsText = (labels: readonly Pick<Label, 'name'>[]): string =>
  labels.length === 0 ? '' : `Labels: ${labels.map((label) => label.name).join(', ')}`;

type PostTileProps = {
  post: PostCard;
  /** The library's search string; opening a post keeps it, so closing the post returns to the same view. */
  search: string;
  labels: ReadonlyMap<number, Label>;
  onToggleWatched: (post: PostCard) => void;
  /**
   * Fade a watched post back, to tell it from the unwatched ones around it. Off in the Watched view, where every post
   * is watched and there is nothing to tell apart (its badge still says it).
   */
  dimWatched?: boolean;
  /** The post's place in the list (its item index), so a Shift-click can tick the posts between it and the last one. */
  index?: number;
  /** The post is ticked. */
  selected?: boolean;
  /** Some post in the grid is ticked: a click on a tile then ticks it instead of opening it (see tileClick). */
  selecting?: boolean;
  /** Ticks or unticks the post; `range` when Shift was held. Without it the tile has no checkbox. */
  onToggleSelected?: (id: number, index: number | null, range: boolean) => void;
};

/** A post that has not loaded yet. */
export function TileSkeleton() {
  return <div aria-hidden className="aspect-[9/16] rounded-xl bg-raised motion-safe:animate-pulse" />;
}

/**
 * A tile's badges are painted on every mounted tile, so they carry no backdrop blur: each blur is a layer of its own
 * that re-blurs the thumbnail under it as the grid scrolls, for nothing to see on a chip this small. A fill dark
 * enough for white 10 px text over a white thumbnail (AA) does the work instead.
 */
const badge =
  'inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[10px] font-semibold leading-none text-white ring-1 ring-white/10';
/** Above the owner's name, darker and allowed to wrap on a narrow tile. */
const notAvailable = 'mb-1.5 inline-block rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium leading-tight text-white';
/**
 * 44×44 px to tap on a touch screen (see `tap-target`), the column spaced so that those areas do not overlap. The
 * display is set per button: some show only with a mouse, the ⋯ menu only on a touch screen. The frosted look stays for
 * the mouse, where they show on one tile at a time; a touch screen shows two on every tile, so there they are plain
 * (and a step darker). A pressed button's own colour still wins: `aria-pressed:` outranks a plain class.
 */
const action =
  'size-8 place-items-center rounded-full bg-black/45 text-white shadow-lg shadow-black/30 ring-1 ring-white/15 backdrop-blur-md hover:bg-white hover:text-neutral-900 pointer-coarse:backdrop-filter-none pointer-coarse:bg-black/55 tap-target';
/** A quick action that a touch screen keeps in the ⋯ menu instead, so a small tile is not covered in buttons. */
const mouseOnly = 'grid pointer-coarse:hidden';
/** The checkbox's own change is ignored: the click says whether Shift was held (see the list's rows). */
const ignoreChange = () => {};
/** No text is selected on the way when Shift-clicking a range. */
const noShiftSelect = (e: { shiftKey: boolean; preventDefault: () => void }) => {
  if (e.shiftKey) e.preventDefault();
};
const menuItem =
  'flex w-full items-center gap-2.5 rounded-md ps-2.5 pe-3 py-2 text-start text-sm hover:bg-raised aria-disabled:opacity-60 pointer-coarse:min-h-11';

/** What is open over the tile: the ⋯ menu, or a picker hanging from the button (or the ⋯) it was opened from. */
type Open = { what: 'menu' | 'label' | 'folder'; anchor: RefObject<HTMLButtonElement | null> } | null;

/**
 * One post in the grid: a 9:16 tile showing its thumbnail (or, until there is one, the owner's colors) with its kind,
 * owner, caption and labels over it, and badges for a private account, a post Instagram no longer shows, and its
 * download. Watched posts fade back (but not in the Watched view). Hovering (or tabbing into) a tile shows buttons to mark it watched, label it,
 * file it in a folder and download it. A touch screen has no hover, so there the buttons always show, and only two of
 * them: watched, and ⋯ for the rest (labels, folders, download, select), so that a small tile is not covered in buttons.
 * The tile itself is a link to the post.
 *
 * A round checkbox in the top corner ticks the post for the grid's bulk bar: it shows on hover with a mouse (in place of
 * the kind badge), and on a touch screen ⋯ → Select ticks the first post. Once any post is ticked every tile shows its
 * box, the per-post buttons go away (the bulk bar does their work), and a click or tap on a tile ticks it.
 */
export const PostTile = memo(function PostTile({
  post,
  search,
  labels,
  onToggleWatched,
  dimWatched = true,
  index,
  selected = false,
  selecting = false,
  onToggleSelected,
}: PostTileProps) {
  const [open, setOpen] = useState<Open>(null);
  const labelButton = useRef<HTMLButtonElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // A second press closes what the button opened: for ⋯, the menu or a picker opened from it.
  const toggle = (what: 'menu' | 'label' | 'folder', anchor: RefObject<HTMLButtonElement | null>) =>
    setOpen(open?.anchor === anchor ? null : { what, anchor });
  const isOpen = (what: 'menu' | 'label' | 'folder', anchor: RefObject<HTMLButtonElement | null>) =>
    open?.what === what && open.anchor === anchor;
  const close = () => setOpen(null);

  const owner = post.ownerUsername;
  const dots = post.labelIds.map((id) => labels.get(id)).filter((label): label is Label => label !== undefined);
  // The buttons stay while a picker is open, even after the pointer has moved onto the picker. Only the
  // buttons take clicks (the column around them does not), so the rest of the tile opens the post. On a touch
  // screen there is no hover (a tap opens the post at once), so there they always show and take taps.
  const reveal = open
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100';
  const clickable = open
    ? 'pointer-events-auto'
    : 'pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto pointer-coarse:pointer-events-auto';
  // The checkbox: on every tile while picking; otherwise on hover or keyboard focus, and never on a touch screen, where
  // a tap on it would come too close to opening the post (⋯ → Select starts picking there).
  const box = selecting
    ? ''
    : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto pointer-coarse:hidden';
  // The kind badge makes room for the box: beside it while picking, out of its way while it shows on hover.
  const kindPlace = !onToggleSelected
    ? 'start-2'
    : selecting
      ? 'start-10'
      : 'start-2 motion-safe:transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 pointer-coarse:opacity-100';
  const ring = selected
    ? 'ring-[3px] ring-accent'
    : 'ring-1 ring-fg/6 hover:ring-2 hover:ring-accent/70 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-accent';
  const ownerName = owner ? `@${owner}` : 'unknown account';

  return (
    // The keyboard focus of the link shows as a ring round the tile, on the page's own colour, like the hover ring: an
    // outline inside the tile would be drawn over the thumbnail and could vanish into it.
    <div role="listitem" className={`group relative aspect-[9/16] overflow-hidden rounded-xl bg-raised shadow-sm ${ring} motion-safe:transition-[box-shadow,translate] motion-safe:duration-200 hover:shadow-float motion-safe:hover:-translate-y-0.5`}>
      <Link
        to={postLink(post, search)}
        onMouseDown={selecting ? noShiftSelect : undefined}
        onClick={(e) => {
          const what = tileClick({ selecting, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
          if (what === 'open' || !onToggleSelected) return;
          e.preventDefault();
          onToggleSelected(post.id, index ?? null, what === 'range');
        }}
        className="absolute inset-0 block text-white outline-none"
      >
        <div
          className={`absolute inset-0 motion-safe:transition-[opacity,filter] motion-safe:duration-200 ${post.watched && dimWatched ? 'opacity-45 saturate-50 group-hover:opacity-95 group-hover:saturate-100 group-focus-within:opacity-95 group-focus-within:saturate-100' : ''}`}
          style={{ backgroundImage: placeholderGradient(owner) }}
        >
          {/* Under the thumbnail: what shows while there is none, so an empty tile still says what it holds. */}
          <KindIcon kind={post.kind} className="absolute start-1/2 top-[42%] size-10 -translate-1/2 text-white/15" />
          <Thumbnail post={post} className="absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]" />
          <span className={`${badge} absolute top-2 ${kindPlace}`}>
            <KindIcon kind={post.kind} className="size-3" />
            {POST_KIND[post.kind].name}
          </span>
          <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 via-black/50 to-transparent ps-2.5 pe-2.5 pb-2.5 pt-10">
            {post.igStatus === 'unavailable' && (
              <span className={notAvailable}>Not available on Instagram</span>
            )}
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
                {owner ? <bdi>@{owner}</bdi> : <span className="font-normal italic text-white/70">unknown account</span>}
              </span>
              {dots.length > 0 && (
                <span className="flex shrink-0 items-center gap-1">
                  {/* After the owner, so the link's name still starts with the account. */}
                  <span className="sr-only">{labelsText(dots)}</span>
                  {dots.slice(0, MAX_DOTS).map((label) => (
                    <span
                      key={label.id}
                      aria-hidden
                      title={label.name}
                      className="size-2.5 rounded-full ring-1 ring-white/70"
                      style={{ backgroundColor: label.color }}
                    />
                  ))}
                  {dots.length > MAX_DOTS && <span aria-hidden className="text-[10px] text-white/80">+{dots.length - MAX_DOTS}</span>}
                </span>
              )}
            </div>
            {post.captionPreview !== '' && (
              <Caption text={post.captionPreview} className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-white/85" />
            )}
          </div>
          {selected && <div aria-hidden className="absolute inset-0 bg-accent/20" />}
        </div>
        <div className="absolute end-2 top-2 flex flex-col items-end gap-1">
          {post.watched && (
            <span className={`${badge} bg-emerald-400/90 text-emerald-950 ring-emerald-300/40`}>
              <CheckIcon className="size-3" strokeWidth={2.75} />
              Watched
            </span>
          )}
          {post.removed && <span className={`${badge} bg-red-700/85`}>Removed</span>}
          <TileDownloadBadge post={post} className={badge} />
          {post.isPrivate === true && (
            <span className={badge} title="From a private account">
              <LockIcon className="size-3" strokeWidth={2.25} />
              Private
            </span>
          )}
          {post.hasNote && (
            <span className={`${badge} px-1.5`} role="img" aria-label="Has a note" title="Has a note">
              <NoteIcon className="size-3" strokeWidth={2.25} />
            </span>
          )}
        </div>
      </Link>

      {onToggleSelected && (
        // The box itself takes the click (a label's forwarded click may not say whether Shift was held); on a touch screen
        // the label's wider area (tap-target) forwards a tap to it.
        <label onMouseDown={noShiftSelect} className={`absolute start-2 top-2 grid cursor-pointer place-items-center tap-target motion-safe:transition-opacity ${box}`}>
          <input
            type="checkbox"
            checked={selected}
            onClick={(e) => onToggleSelected(post.id, index ?? null, e.shiftKey)}
            onChange={ignoreChange}
            aria-label={`Select post by ${ownerName}`}
            className="peer size-6 cursor-pointer appearance-none rounded-full border-2 border-white/90 bg-black/35 shadow-md shadow-black/30 [grid-area:1/1] checked:border-accent checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          />
          <CheckIcon aria-hidden strokeWidth={3} className="pointer-events-none size-3.5 text-on-accent opacity-0 [grid-area:1/1] peer-checked:opacity-100" />
        </label>
      )}

      {!selecting && (
        <div className={`pointer-events-none absolute end-2 top-1/2 flex -translate-y-1/2 flex-col gap-1.5 pointer-coarse:gap-3 motion-safe:transition-opacity ${reveal}`}>
          <button
            type="button"
            onClick={() => onToggleWatched(post)}
            aria-pressed={post.watched}
            aria-label={post.watched ? 'Mark as not watched' : 'Mark as watched'}
            title={post.watched ? 'Mark as not watched' : 'Mark as watched'}
            className={`${action} grid ${clickable} aria-pressed:bg-emerald-400 aria-pressed:text-emerald-950 aria-pressed:ring-emerald-300/50`}
          >
            <CheckIcon strokeWidth={2.5} />
          </button>
          <button
            ref={labelButton}
            type="button"
            onClick={() => toggle('label', labelButton)}
            aria-haspopup="dialog"
            aria-expanded={isOpen('label', labelButton)}
            aria-label="Labels"
            title="Labels"
            className={`${action} ${mouseOnly} ${clickable}`}
          >
            <TagIcon />
          </button>
          <button
            ref={folderButton}
            type="button"
            onClick={() => toggle('folder', folderButton)}
            aria-haspopup="dialog"
            aria-expanded={isOpen('folder', folderButton)}
            aria-label="Folders"
            title="Folders"
            className={`${action} ${mouseOnly} ${clickable}`}
          >
            <FolderIcon />
          </button>
          <TileDownloadAction post={post} className={`tap-target ${mouseOnly} ${clickable}`} />
          <button
            ref={moreButton}
            type="button"
            onClick={() => toggle('menu', moreButton)}
            aria-haspopup="dialog"
            aria-expanded={open?.anchor === moreButton}
            aria-label="More actions"
            title="More actions"
            className={`${action} hidden pointer-coarse:grid ${clickable}`}
          >
            <MoreIcon strokeWidth={2.5} />
          </button>
        </div>
      )}

      {open?.what === 'menu' && (
        // Plain buttons in a small dialog (as the pickers are), Tab between them, rather than a menu that would promise
        // arrow keys.
        <Popover anchor={moreButton} onClose={close} label="More actions" align="end">
          {onToggleSelected && (
            <button
              type="button"
              onClick={() => {
                close();
                onToggleSelected(post.id, index ?? null, false);
              }}
              className={menuItem}
            >
              <CheckIcon className="size-4 text-muted" />
              Select
            </button>
          )}
          <button type="button" onClick={() => setOpen({ what: 'label', anchor: moreButton })} className={menuItem}>
            <TagIcon className="size-4 text-muted" />
            Labels…
          </button>
          <button type="button" onClick={() => setOpen({ what: 'folder', anchor: moreButton })} className={menuItem}>
            <FolderIcon className="size-4 text-muted" />
            Folders…
          </button>
          <TileDownloadMenuItem post={post} onDone={close} className={menuItem} />
        </Popover>
      )}
      {open?.what === 'label' && (
        <LabelPicker anchor={open.anchor} postIds={[post.id]} current={post.labelIds} onDone={close} />
      )}
      {open?.what === 'folder' && (
        <FolderPicker anchor={open.anchor} postIds={[post.id]} current={post.folderIds} onDone={close} />
      )}
    </div>
  );
});
