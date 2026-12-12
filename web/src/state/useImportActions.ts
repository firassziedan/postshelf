import { ApiError, isLockedError } from '../api/client.ts';
import { useCommitImport, useDiscardImport, useUploadImport } from '../api/hooks.ts';
import { prepareImportFiles } from '../lib/importFiles.ts';
import { errorMessage } from '../queryClient.ts';
import { importFlow } from './importFlow.ts';

const { dispatch } = importFlow;

/** The upload in progress, so that Cancel can stop it. At most one: choosing is only possible when idle. */
let uploading: AbortController | null = null;

const isCancel = (err: unknown) => err instanceof Error && err.name === 'AbortError';
/** The server no longer has this import (not found, or not staged any more): its preview is out of date. */
const isGone = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 409);

/** What a failed commit or discard does to the flow. Refused because the dashboard locked: no message, it is forgotten. */
const failedWith = (err: unknown) => {
  if (isLockedError(err)) dispatch({ type: 'locked' });
  else dispatch(isGone(err) ? { type: 'stale', message: errorMessage(err) } : { type: 'failed', message: errorMessage(err) });
};

/**
 * The dashboard locked (A14): an upload still sending stops, and the import page's job is forgotten, with no message
 * about it, so the page that opens after the next unlock starts afresh.
 */
export function forgetImport(): void {
  uploading?.abort();
  dispatch({ type: 'locked' });
}

/**
 * What the import page can do, each step reported to {@link importFlow}. Failures are put there as
 * messages, never thrown: the page shows them in its own box. The steps outlive the component that
 * started them: leaving the page does not stop an upload or a commit, and the result is waiting when the
 * page is opened again.
 */
export function useImportActions() {
  const upload = useUploadImport();
  const commit = useCommitImport();
  const discard = useDiscardImport();

  /** Takes the files the user chose (JSON files or ZIPs), uploads them and leaves the preview in the flow. */
  async function choose(chosen: File[]): Promise<void> {
    if (chosen.length === 0 || importFlow.getSnapshot().step !== 'choose') return;
    let files: File[];
    try {
      files = await prepareImportFiles(chosen, (name) => dispatch({ type: 'reading', name }));
    } catch (err) {
      dispatch({ type: 'failed', message: errorMessage(err) });
      return;
    }

    const controller = new AbortController();
    uploading = controller;
    dispatch({ type: 'uploading', names: files.map((f) => f.name), total: files.reduce((sum, f) => sum + f.size, 0) });
    try {
      const preview = await upload.mutateAsync({
        files,
        signal: controller.signal,
        onProgress: ({ sent, total }) => dispatch({ type: 'progress', sent, total }),
      });
      dispatch({ type: 'previewed', preview });
    } catch (err) {
      if (isLockedError(err)) dispatch({ type: 'locked' });
      else dispatch(isCancel(err) ? { type: 'cancelled' } : { type: 'failed', message: errorMessage(err) });
    } finally {
      if (uploading === controller) uploading = null;
    }
  }

  /** Stops an upload that is still sending. Once everything is sent the server is working and it cannot be taken back. */
  const cancelUpload = () => uploading?.abort();

  /** Imports what the preview shows. A second call while one is running is ignored. */
  async function commitPreview(): Promise<void> {
    const state = importFlow.getSnapshot();
    if (state.step !== 'preview' || !dispatch({ type: 'committing' })) return;
    try {
      dispatch({ type: 'committed', result: await commit.mutateAsync(state.preview.importId) });
    } catch (err) {
      failedWith(err);
    }
  }

  /** Throws away what the preview shows; nothing in the library changes. */
  async function discardPreview(): Promise<void> {
    const state = importFlow.getSnapshot();
    if (state.step !== 'preview' || !dispatch({ type: 'discarding' })) return;
    try {
      await discard.mutateAsync(state.preview.importId);
      dispatch({ type: 'discarded' });
    } catch (err) {
      failedWith(err);
    }
  }

  return { choose, cancelUpload, commitPreview, discardPreview };
}
