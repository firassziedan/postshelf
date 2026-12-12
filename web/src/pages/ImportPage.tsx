import { useEffect, useSyncExternalStore } from 'react';
import { AppShell } from '../components/AppShell.tsx';
import { ImportDropZone } from '../components/ImportDropZone.tsx';
import { ImportHistory } from '../components/ImportHistory.tsx';
import { ImportPreviewCard } from '../components/ImportPreviewCard.tsx';
import { ReadingCard, UploadCard } from '../components/ImportProgress.tsx';
import { ImportResultCard } from '../components/ImportResultCard.tsx';
import { Sidebar } from '../components/Sidebar.tsx';
import { ErrorBox } from '../components/importUi.tsx';
import { importFlow } from '../state/importFlow.ts';
import { useImportActions } from '../state/useImportActions.ts';

/**
 * Bring in a newer Instagram export: choose it (or drop it), read what it would change, then confirm or
 * discard. Where things stand lives in {@link importFlow}, which outlives this page, so a preview that
 * is waiting for a decision is still here after a look at the library.
 */
export function ImportPage() {
  const flow = useSyncExternalStore(importFlow.subscribe, importFlow.getSnapshot, importFlow.getSnapshot);
  const actions = useImportActions();
  useEffect(() => () => void importFlow.dispatch({ type: 'left' }), []);
  const dismissError = () => void importFlow.dispatch({ type: 'dismissError' });

  return (
    <AppShell sidebar={<Sidebar />}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 ps-4 pe-4 py-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Import</h1>
          <p className="text-sm text-muted">
            Bring in a newer export from Instagram. Posts you already have are left alone, only the missing ones are
            added, and nothing changes until you confirm.
          </p>
        </header>

        {flow.step === 'choose' && (
          <>
            {flow.error !== null && <ErrorBox message={flow.error} onDismiss={dismissError} />}
            {flow.notice !== null && (
              <p role="status" className="text-sm text-muted">
                {flow.notice}
              </p>
            )}
            <ImportDropZone onFiles={(files) => void actions.choose(files)} focusButton={flow.error !== null || flow.notice !== null} />
          </>
        )}
        {flow.step === 'reading' && <ReadingCard name={flow.name} />}
        {flow.step === 'uploading' && (
          <UploadCard names={flow.names} sent={flow.sent} total={flow.total} onCancel={actions.cancelUpload} />
        )}
        {flow.step === 'preview' && (
          <ImportPreviewCard
            state={flow}
            onCommit={() => void actions.commitPreview()}
            onDiscard={() => void actions.discardPreview()}
            onDismissError={dismissError}
          />
        )}
        {flow.step === 'done' && (
          <ImportResultCard result={flow.result} onAgain={() => void importFlow.dispatch({ type: 'restart' })} />
        )}

        <ImportHistory pendingId={flow.step === 'preview' ? flow.preview.importId : null} />
      </div>
    </AppShell>
  );
}
