import { useState } from 'react';
import type { ImportSummary } from '../../../shared/types.ts';
import { useDiscardImport, useImports } from '../api/hooks.ts';
import { importStatus, whenLabel } from '../lib/importCopy.ts';
import { errorMessage } from '../queryClient.ts';
import { card, outlineButton } from './importUi.tsx';

const number = (value: number | null) => (value === null ? '–' : value.toLocaleString());

const head = 'py-2 font-medium';
const cell = 'py-2.5 align-baseline';

/**
 * Every import so far, newest first. An import that was staged but never decided (the page was closed or
 * reloaded on its preview) stays listed as "Not imported yet" and can be discarded here; the one whose
 * preview is on screen (`pendingId`) is decided there instead. So can one stuck while being read (its
 * process died mid-upload).
 */
export function ImportHistory({ pendingId }: { pendingId: number | null }) {
  const imports = useImports();
  const discard = useDiscardImport();
  const [discarding, setDiscarding] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now() / 1000;

  async function discardLeftover(id: number) {
    setDiscarding(id);
    setError(null);
    try {
      await discard.mutateAsync(id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDiscarding(null);
    }
  }

  return (
    <section aria-labelledby="history-title" className="flex flex-col gap-2">
      <h2 id="history-title" className="text-sm font-semibold">
        Import history
      </h2>
      {error && (
        <p role="alert" className="rounded-lg border border-danger/60 bg-danger/10 ps-4 pe-4 py-2 text-sm wrap-anywhere">
          {error}
        </p>
      )}
      {imports.isPending ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : imports.isError ? (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span className="wrap-anywhere">Could not load the history: {errorMessage(imports.error)}</span>
          <button type="button" onClick={() => void imports.refetch()} className={outlineButton}>
            Try again
          </button>
        </div>
      ) : imports.data.length === 0 ? (
        <p className="text-sm text-muted">No imports yet. Each one you make will be listed here.</p>
      ) : (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only">Past imports, newest first</caption>
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th scope="col" className={`${head} ps-4 pe-3 text-start`}>When</th>
                <th scope="col" className={`${head} pe-3 text-start`}>Files</th>
                <th scope="col" className={`${head} pe-3 text-start`}>Result</th>
                <th scope="col" className={`${head} pe-3 text-end`}>Added</th>
                <th scope="col" className={`${head} pe-3 text-end`}>Marked removed</th>
                <th scope="col" className={`${head} pe-4 text-end`}>Restored</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {imports.data.map((row: ImportSummary) => {
                const status = importStatus(row, now, pendingId);
                return (
                  <tr key={row.id}>
                    <td className={`${cell} ps-4 pe-3 whitespace-nowrap`}>
                      {whenLabel(row.committedAt ?? row.stagedAt ?? row.startedAt)}
                    </td>
                    <td className={`${cell} max-w-56 truncate pe-3`} title={row.filenames.join(', ')}>
                      {row.filenames.join(', ')}
                    </td>
                    <td className={`${cell} pe-3 whitespace-nowrap`}>
                      {status.label}
                      {status.discardable && (
                        <>
                          {row.status === 'staging' && ' —'}
                          <button
                            type="button"
                            onClick={() => void discardLeftover(row.id)}
                            disabled={discarding !== null}
                            className="ms-2 text-accent underline underline-offset-2 hover:no-underline disabled:opacity-60"
                          >
                            {discarding === row.id ? 'Discarding…' : 'Discard'}
                          </button>
                        </>
                      )}
                    </td>
                    <td className={`${cell} pe-3 text-end tabular-nums`}>{number(row.added)}</td>
                    <td className={`${cell} pe-3 text-end tabular-nums`}>{number(row.markedRemoved)}</td>
                    <td className={`${cell} pe-4 text-end tabular-nums`}>{number(row.restored)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
