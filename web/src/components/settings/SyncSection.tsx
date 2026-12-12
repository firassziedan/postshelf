import { useQuery } from '@tanstack/react-query';
import type { InstagramStatus } from '../../../../shared/instagram.ts';
import { syncStatusOptions, useSyncAction } from '../../api/instagram.ts';
import { SYNC_PACE_SENTENCE, syncLine, syncNote } from '../../lib/instagramCopy.ts';
import { errorMessage } from '../../queryClient.ts';
import { Spinner, card, outlineButton, solidButton } from '../importUi.tsx';

/**
 * Sync saved posts: where the background sync stands, in one sentence, with Start (while it is off), or Stop and
 * Sync now (while it is on; Sync now only between runs). The status comes from the `sync` events, so the sentence
 * follows the sync page by page. `instagram` (undefined until it has loaded) gives the budget's reset time while the
 * sync waits on it. A failed button press raises the app's error toast.
 */
export function SyncSection({ instagram }: { instagram: InstagramStatus | undefined }) {
  const sync = useQuery(syncStatusOptions());
  const action = useSyncAction();
  const status = sync.data;
  const busy = action.isPending;
  const note = status === undefined ? null : syncNote(status);
  return (
    <section aria-labelledby="sync-title" className="flex flex-col gap-3">
      <h2 id="sync-title" className="text-lg font-semibold tracking-tight">
        Sync saved posts
      </h2>
      <p className="text-sm text-muted">
        The sync reads your saved posts from Instagram, 50 at a time, as background work: every post gets its
        thumbnail, and posts you saved after your export join the library. After the first pass it only looks for new
        saves. It never changes what you wrote or organized.
      </p>
      <div className={`${card} flex flex-col gap-3 ps-4 pe-4 py-4`}>
        {sync.isPending && <p className="text-sm text-muted">Loading…</p>}
        {sync.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <span className="wrap-anywhere">Could not load the sync's status: {errorMessage(sync.error)}</span>
            <button type="button" onClick={() => void sync.refetch()} className={outlineButton}>
              Try again
            </button>
          </div>
        )}
        {status !== undefined && (
          <>
            <p dir="auto" className="text-sm font-medium tabular-nums wrap-anywhere">
              {syncLine(status, instagram?.pacer ?? null, Date.now())}
            </p>
            {note !== null && (
              <p dir="auto" className="text-sm text-muted wrap-anywhere">
                {note}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {status.enabled ? (
                <>
                  <button type="button" onClick={() => action.mutate('stop')} disabled={busy} className={outlineButton}>
                    Stop
                  </button>
                  <button
                    type="button"
                    onClick={() => action.mutate('now')}
                    disabled={busy || status.state !== 'idle'}
                    className={outlineButton}
                  >
                    Sync now
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => action.mutate('start')} disabled={busy} className={solidButton}>
                  Start
                </button>
              )}
              {busy && <Spinner />}
            </div>
          </>
        )}
        <p className="text-xs text-muted">{SYNC_PACE_SENTENCE}</p>
      </div>
    </section>
  );
}
