import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { downloadsStatusOptions, useDownloadSettings, useSetMinFreeGb } from '../../api/downloads.ts';
import { blockedMessage, diskSpace, downloadPercent, queueLine } from '../../lib/downloadCopy.ts';
import { formatBytes } from '../../lib/importCopy.ts';
import { errorMessage } from '../../queryClient.ts';
import { Spinner, card, outlineButton } from '../importUi.tsx';

const label = 'w-36 shrink-0 text-sm text-muted';

/** The free space to keep, as a whole number of GB from 1 to 500; null for anything else. */
const parseGb = (text: string): number | null => (/^\d{1,3}$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 500 ? Number(text) : null);

/**
 * Downloads: where the files go, the free space on that disk and the minimum to keep (editable), what the queue holds,
 * and why it waits when it does (until when, on Instagram's limit). The status is read again whenever the section
 * opens, for the free space as it is now, and then follows the server's `downloads` events, so the counts and the
 * downloads under way move as they happen.
 */
export function DownloadsSection() {
  const status = useQuery({ ...downloadsStatusOptions(), refetchOnMount: 'always' });
  const settings = useDownloadSettings();
  const save = useSetMinFreeGb();
  const [text, setText] = useState('');
  const stored = settings.data?.minFreeGb;
  useEffect(() => {
    if (stored !== undefined) setText(String(stored));
  }, [stored]);
  const data = status.data;
  const blocked = data === undefined ? null : blockedMessage(data);
  const gb = parseGb(text);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (gb === null || save.isPending) return;
    save.mutate(gb);
  };

  return (
    <section aria-labelledby="downloads-title" className="flex flex-col gap-3">
      <h2 id="downloads-title" className="text-lg font-semibold tracking-tight">
        Downloads
      </h2>
      <p className="text-sm text-muted">
        A download keeps a post on this computer for good: one folder per post, named after its account and its code, with its
        photos and videos and a post.json that describes it (caption, account, saved date, labels, folders, your note).
        Two posts download at a time. A downloaded post plays from its files, even once Instagram no longer shows it.
      </p>
      <div className={`${card} flex flex-col gap-3 ps-4 pe-4 py-4`}>
        {(status.isError || settings.isError) && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <span className="wrap-anywhere">Could not load the downloads: {errorMessage(status.error ?? settings.error)}</span>
            <button
              type="button"
              onClick={() => {
                void status.refetch();
                void settings.refetch();
              }}
              className={outlineButton}
            >
              Try again
            </button>
          </div>
        )}
        <div className="flex items-baseline gap-3">
          <span className={label}>Folder</span>
          <code dir="ltr" className="min-w-0 text-sm wrap-anywhere">
            {settings.data?.folder ?? '…'}
          </code>
        </div>
        <div className="flex items-baseline gap-3">
          <span className={label}>Free on that disk</span>
          <span className="text-sm tabular-nums">
            {data === undefined ? '…' : data.freeBytes === null ? "Can't be read" : diskSpace(data.freeBytes)}
          </span>
        </div>
        <form onSubmit={submit} className="flex flex-wrap items-center gap-3">
          <label htmlFor="min-free-gb" className={label}>
            Keep at least
          </label>
          <span className="flex items-center gap-2 text-sm">
            <input
              id="min-free-gb"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              step={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={text !== '' && gb === null ? true : undefined}
              aria-describedby="min-free-help"
              className="w-20 rounded-md border border-line bg-canvas ps-2 pe-2 py-1 text-sm tabular-nums aria-invalid:border-danger"
            />
            GB free
          </span>
          <button type="submit" disabled={gb === null || gb === stored || save.isPending} className={outlineButton}>
            Save
          </button>
          {save.isPending && <Spinner />}
          <span id="min-free-help" className="w-full text-xs text-muted">
            Downloads stop before the free space would drop below this (a whole number from 1 to 500).
          </span>
          {save.isError && (
            <p role="alert" className="w-full text-sm text-danger wrap-anywhere">
              Could not save the minimum: {errorMessage(save.error)}
            </p>
          )}
        </form>
        <div className="flex items-baseline gap-3">
          <span className={label}>Queue</span>
          <span dir="auto" className="text-sm tabular-nums">
            {data === undefined ? 'Loading…' : queueLine(data)}
          </span>
        </div>
        {data !== undefined && data.current.length > 0 && (
          <ul aria-label="Downloading now" className="flex flex-col gap-1 ps-39 text-xs text-muted tabular-nums">
            {data.current.map((c) => {
              const percent = downloadPercent(c.bytes, c.totalBytes);
              return (
                <li key={c.postId}>
                  {c.shortcode} · {percent === null ? formatBytes(c.bytes) : `${percent}%`}
                </li>
              );
            })}
          </ul>
        )}
        {blocked !== null && (
          <p role="status" dir="auto" className="rounded-md border border-warning/60 bg-warning/10 ps-3 pe-3 py-2 text-sm wrap-anywhere">
            {blocked}
          </p>
        )}
      </div>
    </section>
  );
}
