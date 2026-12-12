import { useInstagramStatus } from '../api/instagram.ts';
import { AppShell } from '../components/AppShell.tsx';
import { Sidebar } from '../components/Sidebar.tsx';
import { outlineButton } from '../components/importUi.tsx';
import { ActivitySection } from '../components/settings/ActivitySection.tsx';
import { BridgeSection } from '../components/settings/BridgeSection.tsx';
import { DownloadsSection } from '../components/settings/DownloadsSection.tsx';
import { SecuritySection } from '../components/settings/SecuritySection.tsx';
import { SyncSection } from '../components/settings/SyncSection.tsx';
import { errorMessage } from '../queryClient.ts';

/** How often the page reads the status again: what changes with time alone (a lane closing) sends no event. */
const STATUS_REFRESH_MS = 15_000;

/**
 * Settings: the password lock first, then connecting Instagram through PostShelf Bridge, syncing the saved posts, downloads,
 * and what the dashboard asks Instagram.
 */
export function SettingsPage() {
  const status = useInstagramStatus(STATUS_REFRESH_MS);
  return (
    <AppShell sidebar={<Sidebar />}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 ps-4 pe-4 py-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted">
            Lock the dashboard with a password, connect it to Instagram, sync your saved posts, keep posts on this computer, and
            see what it asks Instagram.
          </p>
        </header>
        {status.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/60 bg-danger/10 ps-4 pe-4 py-2 text-sm">
            <span className="wrap-anywhere">Could not load Instagram's status: {errorMessage(status.error)}</span>
            <button type="button" onClick={() => void status.refetch()} className={outlineButton}>
              Try again
            </button>
          </div>
        )}
        <SecuritySection />
        <BridgeSection bridge={status.data?.bridge} />
        <SyncSection instagram={status.data} />
        <DownloadsSection />
        {status.data !== undefined && <ActivitySection pacer={status.data.pacer} bridge={status.data.bridge} />}
      </div>
    </AppShell>
  );
}
