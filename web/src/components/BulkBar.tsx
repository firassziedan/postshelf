import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { BulkAction, LibraryQuery } from '../../../shared/types.ts';
import { useQueueDownloads } from '../api/downloads.ts';
import { useBulk } from '../api/hooks.ts';
import { confirmCopy } from '../lib/bulkConfirm.ts';
import type { ConfirmedAction } from '../lib/bulkConfirm.ts';
import { downloadMessage, trashMessage, updatedMessage } from '../lib/bulkMessage.ts';
import { libraryLink } from '../lib/libraryLink.ts';
import { moreAtEnd } from '../lib/scrollEdge.ts';
import { needsConfirm, selectedCount, selectionSummary, toSelector } from '../state/selection.ts';
import type { Selection } from '../state/selection.ts';
import { FolderPicker } from './FolderPicker.tsx';
import { ChevronDownIcon, DownloadIcon, RestoreIcon, TrashIcon } from './icons.tsx';
import { LabelPicker } from './LabelPicker.tsx';
import { Popover } from './Popover.tsx';
import { useToast } from './Toast.tsx';

type Menu = 'addLabel' | 'removeLabel' | 'addToFolder' | 'removeFromFolder';

const pill =
  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-surface ps-3.5 pe-3.5 text-xs font-medium text-fg shadow-sm hover:bg-raised aria-expanded:bg-raised aria-disabled:opacity-60 aria-disabled:hover:bg-surface';

/** The end edge of the actions fades while there are more past it (mirrored in a right-to-left page). */
const FADE_END = '[mask-image:linear-gradient(to_left,transparent,black_2rem)] rtl:[mask-image:linear-gradient(to_right,transparent,black_2rem)]';

/**
 * Whether the row of actions has more past its end edge; follows scrolling, resizing, and `content` (what changes the
 * row's width from inside: the summary's count).
 */
function useMoreAtEnd(row: RefObject<HTMLDivElement | null>, content: string): [boolean, () => void] {
  const [more, setMore] = useState(false);
  const check = () => {
    if (row.current) setMore(moreAtEnd(row.current));
  };
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => setMore(moreAtEnd(el));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [row, content]);
  return [more, check];
}

type BulkBarProps = {
  selection: Selection;
  /** The query on screen. A select-all selection is sent as this whole query, read when the user acts. */
  query: LibraryQuery;
  /** How many posts the query matches. */
  total: number;
  /** An action went through, or the user pressed Clear: the caller unticks everything. */
  onClear: () => void;
  /** Where the bar sits in what holds it: by default the list header's columns after its checkbox. */
  className?: string;
};

/**
 * What can be done to the ticked posts, in one request each: mark them watched or not, add or take off a
 * label, add or take out of a folder, download them, and put them in the Trash (in the Trash view: restore them). After an action a toast says how many posts changed (or
 * were queued for download), the lists and sidebar counts are refetched (by `useBulk`), and the selection is
 * cleared.
 *
 * The actions that run on one click (Mark watched, Mark unwatched, Download, Move to Trash, Restore) ask first when they would touch
 * many posts (see needsConfirm): a small question under the pill, Cancel first. The pickers already take a second,
 * deliberate click. The actions scroll sideways when the bar is narrower than they are, their end edge fading while
 * there are more; Clear stays pinned at the end, always in reach.
 */
export function BulkBar({ selection, query, total, onClear, className = 'col-start-2 -col-end-1' }: BulkBarProps) {
  const toast = useToast();
  const bulk = useBulk();
  const queue = useQueueDownloads();
  const [open, setOpen] = useState<Menu | null>(null);
  const buttons: Record<Menu, RefObject<HTMLButtonElement | null>> = {
    addLabel: useRef<HTMLButtonElement>(null),
    removeLabel: useRef<HTMLButtonElement>(null),
    addToFolder: useRef<HTMLButtonElement>(null),
    removeFromFolder: useRef<HTMLButtonElement>(null),
  };
  const selector = useMemo(() => toSelector(selection, query), [selection, query]);
  const [confirming, setConfirming] = useState<ConfirmedAction | null>(null);
  const confirmButtons: Record<ConfirmedAction, RefObject<HTMLButtonElement | null>> = {
    watched: useRef<HTMLButtonElement>(null),
    unwatched: useRef<HTMLButtonElement>(null),
    download: useRef<HTMLButtonElement>(null),
    trash: useRef<HTMLButtonElement>(null),
    restore: useRef<HTMLButtonElement>(null),
  };
  // In the Trash every post is trashed already: its pill restores them instead.
  const inTrash = query.view === 'trash';
  const asks = needsConfirm(selection, total);
  const summary = selectionSummary(selection, total);
  const actions = useRef<HTMLDivElement>(null);
  const [more, checkMore] = useMoreAtEnd(actions, summary);

  const finished = (result?: { affected: number }) => {
    setOpen(null);
    if (!result) return; // The picker was dismissed without choosing.
    toast.info(updatedMessage(result.affected));
    onClear();
  };
  const mark = (value: boolean) => {
    // Not `disabled`: a focused button that becomes disabled drops keyboard focus to the page top.
    if (bulk.isPending) return;
    const action: BulkAction = { type: 'watched', value };
    // A failure is reported by the query client (a toast). `mutateAsync` rather than `mutate(…, { onSuccess })`
    // so that the result still arrives if the query changed, and this bar went away, while the request ran.
    bulk.mutateAsync({ selector: toSelector(selection, query), action }).then(finished, () => {});
  };
  const download = () => {
    if (queue.isPending) return;
    queue.mutateAsync(toSelector(selection, query)).then((result) => {
      toast.info(downloadMessage(result));
      onClear();
    }, () => {});
  };
  const moveToTrash = (value: boolean) => {
    if (bulk.isPending) return;
    const action: BulkAction = { type: 'trash', value };
    bulk.mutateAsync({ selector: toSelector(selection, query), action }).then((result) => {
      const trash = libraryLink({ ...DEFAULT_QUERY, view: 'trash' });
      // After trashing, a way to the Trash: that is where the posts are restored from.
      toast.info(trashMessage(result.affected, value), value ? { label: 'Open Trash', to: `${trash.pathname}?${trash.search}` } : undefined);
      onClear();
    }, () => {});
  };
  const run = (action: ConfirmedAction) =>
    action === 'download'
      ? download()
      : action === 'trash' || action === 'restore'
        ? moveToTrash(action === 'trash')
        : mark(action === 'watched');
  /** A pill of a one-click action: runs it, or over a large selection opens (or closes) its question. */
  const oneClick = (action: ConfirmedAction, pending: boolean) => {
    if (pending) return;
    if (!asks) run(action);
    else setConfirming(confirming === action ? null : action);
  };
  const confirmProps = (action: ConfirmedAction) =>
    asks ? { ref: confirmButtons[action], 'aria-haspopup': 'dialog' as const, 'aria-expanded': confirming === action } : {};
  const copy = confirming && confirmCopy(confirming, selectedCount(selection, total), selection.mode === 'all');
  const menu = (which: Menu, text: string) => (
    <button
      ref={buttons[which]}
      type="button"
      onClick={() => setOpen(open === which ? null : which)}
      aria-haspopup="dialog"
      aria-expanded={open === which}
      className={pill}
    >
      {text}
      <ChevronDownIcon className="size-3.5 text-muted" />
    </button>
  );

  return (
    <div role="group" aria-label="Bulk actions" className={`${className} flex min-w-0 items-center gap-1.5`}>
      <div
        ref={actions}
        onScroll={checkMore}
        className={`flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${more ? FADE_END : ''}`}
      >
        <span className="me-1 shrink-0 whitespace-nowrap text-sm font-semibold text-accent">
          {summary}
        </span>
        <button
          type="button"
          {...confirmProps('watched')}
          onClick={() => oneClick('watched', bulk.isPending)}
          aria-disabled={bulk.isPending || undefined}
          className={pill}
        >
          Mark watched
        </button>
        <button
          type="button"
          {...confirmProps('unwatched')}
          onClick={() => oneClick('unwatched', bulk.isPending)}
          aria-disabled={bulk.isPending || undefined}
          className={pill}
        >
          Mark unwatched
        </button>
        {menu('addLabel', 'Add label')}
        {menu('removeLabel', 'Remove label')}
        {menu('addToFolder', 'Add to folder')}
        {menu('removeFromFolder', 'Remove from folder')}
        <button
          type="button"
          {...confirmProps('download')}
          onClick={() => oneClick('download', queue.isPending)}
          aria-disabled={queue.isPending || undefined}
          className={pill}
        >
          <DownloadIcon className="size-3.5" />
          Download
        </button>
        {inTrash ? (
          <button
            type="button"
            {...confirmProps('restore')}
            onClick={() => oneClick('restore', bulk.isPending)}
            aria-disabled={bulk.isPending || undefined}
            className={pill}
          >
            <RestoreIcon className="size-3.5" />
            Restore
          </button>
        ) : (
          <button
            type="button"
            {...confirmProps('trash')}
            onClick={() => oneClick('trash', bulk.isPending)}
            aria-disabled={bulk.isPending || undefined}
            className={pill.replace('text-fg', 'text-danger')}
          >
            <TrashIcon className="size-3.5" />
            Move to Trash
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="h-8 shrink-0 rounded-full ps-3 pe-3 text-xs font-medium text-muted hover:bg-raised hover:text-fg tap-target"
      >
        Clear
      </button>

      {confirming && copy && (
        <Popover anchor={confirmButtons[confirming]} onClose={() => setConfirming(null)} label={copy.question}>
          <div className="flex max-w-72 flex-col gap-2 p-2">
            <p>
              {copy.question}
              {copy.detail && <span className="text-muted"> {copy.detail}</span>}
            </p>
            {/* Cancel first: the popover puts the keyboard on the first button, so Enter does not run the action. */}
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setConfirming(null)}
                className="rounded-md px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirming(null);
                  run(confirming);
                }}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-on-accent hover:brightness-110"
              >
                {copy.confirm}
              </button>
            </div>
          </div>
        </Popover>
      )}

      {open === 'addLabel' && (
        <LabelPicker anchor={buttons.addLabel} postIds={[]} selector={selector} bulkMode="add" onDone={finished} />
      )}
      {open === 'removeLabel' && (
        <LabelPicker anchor={buttons.removeLabel} postIds={[]} selector={selector} bulkMode="remove" onDone={finished} />
      )}
      {open === 'addToFolder' && (
        <FolderPicker anchor={buttons.addToFolder} postIds={[]} selector={selector} bulkMode="add" onDone={finished} />
      )}
      {open === 'removeFromFolder' && (
        <FolderPicker anchor={buttons.removeFromFolder} postIds={[]} selector={selector} bulkMode="remove" onDone={finished} />
      )}
    </div>
  );
}
