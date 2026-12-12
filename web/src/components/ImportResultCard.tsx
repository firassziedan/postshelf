import { Link } from 'react-router';
import type { ImportResult } from '../../../shared/types.ts';
import { backupNote, resultFigures } from '../lib/importCopy.ts';
import { FigureRow, card, outlineButton, solidButton, useFocusOnMount } from './importUi.tsx';
import { CheckIcon } from './icons.tsx';

/** What a committed import did, where the backup of the library made just before it is (if one was needed), and the way back. */
export function ImportResultCard({ result, onAgain }: { result: ImportResult; onAgain: () => void }) {
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const figures = resultFigures(result);
  return (
    <section aria-labelledby="result-title" className={`${card} overflow-hidden`}>
      <div className="border-b border-line ps-5 pe-5 py-4">
        <h2 id="result-title" ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-none">
          <span className="grid size-7 place-items-center rounded-full bg-success/15 text-success">
            <CheckIcon className="size-4" strokeWidth={2.5} />
          </span>
          Import complete
        </h2>
      </div>
      <ul className="flex flex-col divide-y divide-line py-1">
        <FigureRow figure={figures.added} tone="accent" />
        <FigureRow figure={figures.markedRemoved} tone="warning" />
        <FigureRow figure={figures.restored} />
        {figures.savedDates && <FigureRow figure={figures.savedDates} />}
      </ul>
      <p className="border-t border-line ps-5 pe-5 py-3 text-sm text-muted">
        {backupNote(result)}
        {result.backupPath !== null && (
          <>
            {' '}
            <span dir="ltr" className="inline-block font-mono text-xs text-fg wrap-anywhere">
              {result.backupPath}
            </span>
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas/50 ps-5 pe-5 py-3">
        <Link to="/" className={solidButton}>
          Back to your library
        </Link>
        <button type="button" onClick={onAgain} className={outlineButton}>
          Import another file
        </button>
      </div>
    </section>
  );
}
