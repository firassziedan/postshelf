import { formatBytes } from '../lib/importCopy.ts';
import { Spinner, card, outlineButton, useFocusOnMount } from './importUi.tsx';

/** A ZIP is being opened in the browser. */
export function ReadingCard({ name }: { name: string }) {
  return (
    <section role="status" className={`${card} flex items-start gap-3 ps-5 pe-5 py-4`}>
      <span className="mt-0.5 text-accent">
        <Spinner />
      </span>
      <div className="min-w-0">
        <h2 className="text-base font-semibold">Reading ZIP…</h2>
        <p className="text-sm text-muted wrap-anywhere">
          Looking for the saved posts in {name}. The rest of the export stays on this computer.
        </p>
      </div>
    </section>
  );
}

type UploadProps = { names: string[]; sent: number; total: number; onCancel: () => void };

/** The files are on their way to the server; once all of it is sent the server is reading it. */
export function UploadCard({ names, sent, total, onCancel }: UploadProps) {
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const allSent = total > 0 && sent >= total;
  const percent = total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0;
  return (
    <section aria-labelledby="upload-title" className={`${card} flex flex-col gap-3 ps-5 pe-5 py-4`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="upload-title" ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
            {allSent ? 'Reading the file…' : 'Uploading…'}
          </h2>
          <p className="text-sm text-muted wrap-anywhere">{names.join(', ')}</p>
        </div>
        {!allSent && (
          <button type="button" onClick={onCancel} className={outlineButton}>
            Cancel
          </button>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-raised"
      >
        <div
          className={`h-full rounded-full bg-accent motion-safe:transition-[width] ${allSent ? 'motion-safe:animate-pulse' : ''}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-xs tabular-nums text-muted">
        {allSent
          ? 'Everything is uploaded. The server is reading it, which takes a few seconds for a big file.'
          : `${formatBytes(sent)} of ${formatBytes(total)} · ${percent}%`}
      </p>
      {/* Said once per phase, not on every progress tick. */}
      <span role="status" className="sr-only">
        {allSent ? 'Upload finished. The server is reading the file.' : 'Uploading'}
      </span>
    </section>
  );
}
