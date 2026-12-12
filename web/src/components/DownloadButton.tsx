import { useState } from 'react';
import type { PostCard, PostDetail } from '../../../shared/types.ts';
import { useDeleteDownload, useDownloadPost, useDownloadsStatus } from '../api/downloads.ts';
import { downloadLabel, downloadPercent, queuedNote } from '../lib/downloadCopy.ts';
import { DownloadIcon } from './icons.tsx';

const button =
  'inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-muted hover:border-accent/50 hover:bg-accent/8 hover:text-fg aria-disabled:opacity-60 aria-disabled:hover:border-line aria-disabled:hover:text-muted';
const small = 'rounded-md px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg';
/** The `D` hint on Download and Retry, as the Watched button shows its `W`. */
const keyHint = (
  <kbd aria-hidden className="rounded border border-current/40 px-1 font-sans text-[10px] leading-4 opacity-70">
    D
  </kbd>
);

/** How far the download of `postId` is, from the queue's status (null while it is not running or its size is unknown). */
function usePercent(postId: number, running: boolean): number | null {
  const current = useDownloadsStatus().data?.current.find((c) => c.postId === postId);
  return running && current !== undefined ? downloadPercent(current.bytes, current.totalBytes) : null;
}

/**
 * The post's download, as the popup shows it: `Download`, `Queued…` (with what the queue waits for, such as
 * Instagram's limit and until when), `Downloading 45%` (from the queue's progress), `✓ Downloaded · 12.3 MB` with
 * Delete download (asked again first), or `Failed: <why>` with Retry. A failed request raises the app's error toast.
 */
export function DownloadButton({ post }: { post: PostCard | PostDetail }) {
  const download = useDownloadPost();
  const remove = useDeleteDownload();
  const [confirming, setConfirming] = useState(false);
  const state = post.downloadState;
  const percent = usePercent(post.id, state === 'downloading');
  const status = useDownloadsStatus().data;
  const note = state === 'queued' && status !== undefined ? queuedNote(status) : null;
  const bytes = 'downloadBytes' in post ? post.downloadBytes : null;
  const error = 'downloadError' in post ? post.downloadError : null;
  const label = downloadLabel(state, { percent, bytes, error });
  const busy = download.isPending || remove.isPending;
  // Not `disabled`: a focused button that becomes disabled drops keyboard focus to the page top.
  const queue = () => {
    if (!busy) download.mutate(post.id);
  };

  if (state === 'none')
    return (
      <button
        type="button"
        onClick={queue}
        aria-disabled={busy || undefined}
        aria-keyshortcuts="D"
        title="Download (D)"
        className={button}
      >
        <DownloadIcon />
        {label}
        {keyHint}
      </button>
    );
  if (state === 'queued' || state === 'downloading')
    return (
      <span role="status" className="flex flex-col gap-1">
        <span className="inline-flex w-fit items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm text-muted tabular-nums">
          <DownloadIcon className="size-4 motion-safe:animate-pulse" />
          {label}
          {percent !== null && (
            <span aria-hidden className="h-1 w-16 overflow-hidden rounded-full bg-raised">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
            </span>
          )}
        </span>
        {note !== null && <span className="text-xs text-muted">{note}</span>}
      </span>
    );
  if (state === 'failed')
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p dir="auto" role="status" className="min-w-0 text-sm text-danger wrap-anywhere">
          {label}
        </p>
        <button
          type="button"
          onClick={queue}
          aria-disabled={busy || undefined}
          aria-keyshortcuts="D"
          title="Download again (D)"
          className={button}
        >
          Retry
          {keyHint}
        </button>
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-success tabular-nums">{label}</span>
      {confirming ? (
        <span role="group" aria-label="Delete download" className="flex flex-wrap items-center gap-1.5 text-xs">
          <span>Delete the downloaded files?</span>
          <button
            type="button"
            autoFocus
            onClick={() => {
              if (busy) return;
              remove.mutate(post.id, { onSettled: () => setConfirming(false) });
            }}
            aria-disabled={busy || undefined}
            className="rounded-md bg-danger px-2 py-1 font-medium text-white hover:bg-danger/90"
          >
            Delete
          </button>
          <button type="button" onClick={() => setConfirming(false)} className={small}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className={small}>
          Delete download
        </button>
      )}
    </div>
  );
}

/** As the tile's other quick actions (PostTile's `action`): frosted for the mouse, plain on a touch screen. */
const quick =
  'size-8 place-items-center rounded-full bg-black/45 text-white shadow-lg shadow-black/30 ring-1 ring-white/15 backdrop-blur-md hover:bg-white hover:text-neutral-900 aria-disabled:opacity-70 pointer-coarse:backdrop-filter-none pointer-coarse:bg-black/55';

/**
 * A tile's download, for its ⬇ quick action and its ⋯ menu: what to call it, whether it is waiting in the queue, and
 * `start`, which queues the post (again, after a failure) unless it is already waiting. Null once it is downloaded
 * (its badge says so).
 */
function useTileDownload(post: PostCard) {
  const download = useDownloadPost();
  const state = post.downloadState;
  if (state === 'done') return null;
  const waiting = state === 'queued' || state === 'downloading';
  const title = waiting ? downloadLabel(state, { percent: null, bytes: null, error: null }) : state === 'failed' ? 'Download again' : 'Download';
  const busy = waiting || download.isPending;
  const start = () => {
    if (!busy) download.mutate(post.id);
  };
  return { title, waiting, busy, start };
}

/**
 * The tile's ⬇ quick action: queues the post (again, after a failure). While it is queued or downloading it says so
 * and does nothing; a downloaded post has none (its badge says it is downloaded). `className` sets its display.
 */
export function TileDownloadAction({ post, className }: { post: PostCard; className: string }) {
  const tile = useTileDownload(post);
  if (!tile) return null;
  return (
    <button
      type="button"
      onClick={tile.start}
      aria-disabled={tile.busy || undefined}
      aria-label={tile.title}
      title={tile.title}
      className={`${quick} ${className}`}
    >
      <DownloadIcon className={`size-4 ${tile.waiting ? 'motion-safe:animate-pulse' : ''}`} />
    </button>
  );
}

/** The same, as an entry of the tile's ⋯ menu on a touch screen; `onDone` closes the menu. */
export function TileDownloadMenuItem({ post, className, onDone }: { post: PostCard; className: string; onDone: () => void }) {
  const tile = useTileDownload(post);
  if (!tile) return null;
  return (
    <button
      type="button"
      onClick={() => {
        tile.start();
        onDone();
      }}
      aria-disabled={tile.busy || undefined}
      className={className}
    >
      <DownloadIcon className={`size-4 ${tile.waiting ? 'motion-safe:animate-pulse' : ''}`} />
      {tile.title}
    </button>
  );
}

/** A downloading tile's share done; only these follow the queue's progress, so other tiles never re-render for it. */
function TileProgress({ postId }: { postId: number }) {
  const percent = usePercent(postId, true);
  return <>{percent === null ? 'Downloading' : `${percent}%`}</>;
}

/** The tile's badge for its download: under way (with its share), downloaded, or failed. None before it is asked for. */
export function TileDownloadBadge({ post, className }: { post: PostCard; className: string }) {
  const state = post.downloadState;
  if (state === 'none') return null;
  if (state === 'done')
    return (
      <span className={`${className} bg-sky-400/90 text-sky-950 ring-sky-300/40`} title="Downloaded to this computer">
        <DownloadIcon className="size-3" strokeWidth={2.5} />
        Downloaded
      </span>
    );
  if (state === 'failed') return <span className={`${className} bg-red-700/85`}>Download failed</span>;
  return (
    <span className={`${className} tabular-nums`}>
      <DownloadIcon className="size-3" strokeWidth={2.5} />
      {state === 'queued' ? 'Queued' : <TileProgress postId={post.id} />}
    </span>
  );
}
