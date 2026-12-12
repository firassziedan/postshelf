import { useCounts } from '../api/hooks.ts';
import { previewFigures, removalNote, removalWarning, whenLabel } from '../lib/importCopy.ts';
import type { ImportFlow } from '../state/importFlow.ts';
import { ErrorBox, FigureRow, Spinner, card, outlineButton, solidButton, useFocusOnMount } from './importUi.tsx';
import { AlertIcon } from './icons.tsx';

type Props = {
  state: Extract<ImportFlow, { step: 'preview' }>;
  onCommit: () => void;
  onDiscard: () => void;
  onDismissError: () => void;
};

/**
 * What importing the staged file would do, in numbers, and the two ways out: Import and Discard. Nothing in
 * the library has changed yet. While an import runs (a first one of a whole library takes tens of seconds)
 * both buttons are off, so it cannot be started twice or discarded from under itself.
 */
export function ImportPreviewCard({ state, onCommit, onDiscard, onDismissError }: Props) {
  const { preview, busy, error } = state;
  const libraryTotal = useCounts().data?.total;
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const figures = previewFigures(preview);
  const warning = removalWarning(preview.toMarkRemoved, libraryTotal);
  const note = removalNote(preview);
  const committing = busy === 'committing';
  const newest = whenLabel(preview.newestSavedAt);

  return (
    <section aria-labelledby="preview-title" aria-busy={busy !== null} className={`${card} overflow-hidden`}>
      <div className="flex flex-col gap-1 border-b border-line ps-5 pe-5 py-4">
        <h2 id="preview-title" ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
          Ready to import
        </h2>
        <p className="text-sm text-muted wrap-anywhere">
          {preview.filenames.join(', ')} · {preview.itemsInFile.toLocaleString()} {preview.itemsInFile === 1 ? 'item' : 'items'}
          {newest && ` · newest saved ${newest}`}
        </p>
      </div>

      {warning && (
        <div role="alert" className="flex items-start gap-3 border-b border-warning/60 border-s-4 border-s-warning bg-warning/15 ps-4 pe-5 py-4">
          <AlertIcon className="size-6 text-warning" />
          <p className="text-base font-semibold">{warning}</p>
        </div>
      )}

      <ul className="flex flex-col divide-y divide-line py-1">
        <FigureRow figure={figures.newPosts} tone="accent" />
        <FigureRow figure={figures.alreadyPresent} />
        <FigureRow figure={figures.markedRemoved} tone="warning" />
        {figures.restored && <FigureRow figure={figures.restored} />}
        {figures.savedDates && <FigureRow figure={figures.savedDates} />}
        {figures.unreadable && <FigureRow figure={figures.unreadable} small />}
        {figures.duplicates && <FigureRow figure={figures.duplicates} small />}
      </ul>
      {note && <p className="border-t border-line ps-5 pe-5 py-3 text-sm text-muted">{note}</p>}

      {error && (
        <div className="border-t border-line ps-5 pe-5 py-3">
          <ErrorBox message={error} onDismiss={onDismissError} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas/50 ps-5 pe-5 py-3">
        {/* With the warning up, the safe choice is the one that stands out. */}
        <button type="button" onClick={onCommit} disabled={busy !== null} className={warning ? outlineButton : solidButton}>
          {committing && <Spinner />}
          {committing ? 'Importing…' : 'Import'}
        </button>
        <button type="button" onClick={onDiscard} disabled={busy !== null} className={warning ? solidButton : outlineButton}>
          {busy === 'discarding' ? 'Discarding…' : 'Discard'}
        </button>
        {committing && (
          <p role="status" className="text-sm text-muted">
            This can take up to a minute for a big library. Please wait.
          </p>
        )}
      </div>
    </section>
  );
}
