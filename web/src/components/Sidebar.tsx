import { Link, NavLink, useLocation } from 'react-router';
import type { LibraryView } from '../../../shared/types.ts';
import { useAuthView, useLockNow } from '../api/authHooks.ts';
import { useCounts } from '../api/hooks.ts';
import { libraryLink } from '../lib/libraryLink.ts';
import { useLibraryQuery } from '../state/useLibraryQuery.ts';
import { BanIcon, CircleCheckIcon, DownloadIcon, EyeOffIcon, LayersIcon, LockIcon, SettingsIcon, TrashIcon, UploadIcon } from './icons.tsx';
import { Logo } from './Logo.tsx';
import { FolderSection, LabelSection } from './SidebarCollections.tsx';
import { ProfileSection } from './SidebarProfiles.tsx';
import { countClass, rowClass } from './sidebarStyles.ts';

const VIEWS: { view: LibraryView; name: string; Icon: typeof LayersIcon; count: (c: NonNullable<ReturnType<typeof useCounts>['data']>) => number }[] = [
  { view: 'unwatched', name: 'Unwatched', Icon: EyeOffIcon, count: (c) => c.unwatched },
  { view: 'watched', name: 'Watched', Icon: CircleCheckIcon, count: (c) => c.watched },
  { view: 'all', name: 'All', Icon: LayersIcon, count: (c) => c.total },
  { view: 'downloaded', name: 'Downloaded', Icon: DownloadIcon, count: (c) => c.downloaded },
  { view: 'removed', name: 'Removed from Instagram', Icon: BanIcon, count: (c) => c.removed },
  { view: 'trash', name: 'Trash', Icon: TrashIcon, count: (c) => c.trashed },
];

/** Pages that are not the library: none of its views or filters is the current one there. */
const OTHER_PAGES = new Set(['/import', '/settings', '/profiles']);

/**
 * The navigation column: the views of the library, then folders, labels and profiles (each a filter on the library),
 * with links to the Import and Settings pages at the bottom, and Lock while the password lock is on (it logs this
 * browser out and forgets everything, as a lock does). Works from any page: its links go to the library.
 */
export function Sidebar() {
  const [query] = useLibraryQuery();
  const counts = useCounts().data;
  const { pathname } = useLocation();
  const inLibrary = !OTHER_PAGES.has(pathname);
  const lockOn = useAuthView().status?.enabled === true;
  const lockNow = useLockNow();

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 ps-4 pe-3 pt-5 pb-3">
        <Logo className="size-8 rounded-[9px] shadow-pop" />
        <Link to="/" className="flex min-w-0 flex-col leading-tight">
          <span className="text-[15px] font-semibold tracking-tight">PostShelf</span>
          <span className="text-[11px] text-muted">Your saved posts, offline</span>
        </Link>
      </div>

      <nav aria-label="Library" className="min-h-0 flex-1 overflow-y-auto ps-2.5 pe-2.5 pb-3">
        <ul className="flex flex-col gap-0.5">
          {VIEWS.map(({ view, name, Icon, count }) => {
            const active = inLibrary && query.view === view;
            return (
              <li key={view}>
                <Link to={libraryLink({ ...query, view })} aria-current={active ? 'true' : undefined} className={rowClass(active)}>
                  <Icon className={`size-4 ${active ? '' : 'text-muted'}`} />
                  {/* A name that is cut off ("Removed from Instagram" beside a count) says itself in full on hover. */}
                  <span title={name} className="truncate">
                    {name}
                  </span>
                  <span className={countClass}>{counts ? count(counts).toLocaleString() : ''}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <FolderSection query={query} counts={counts} inLibrary={inLibrary} />
        <LabelSection query={query} counts={counts} inLibrary={inLibrary} />
        <ProfileSection query={query} inLibrary={inLibrary} />
      </nav>

      <div className="mx-2.5 flex flex-col gap-0.5 border-t border-line pt-2">
        <NavLink to="/import" className={({ isActive }) => rowClass(isActive)}>
          <UploadIcon className="size-4 text-muted" />
          Import
        </NavLink>
        <NavLink to="/settings" className={({ isActive }) => rowClass(isActive)}>
          <SettingsIcon className="size-4 text-muted" />
          Settings
        </NavLink>
        {lockOn && (
          <button type="button" onClick={() => lockNow.mutate()} disabled={lockNow.isPending} className={rowClass(false)}>
            <LockIcon className="size-4 text-muted" />
            Lock
          </button>
        )}
      </div>
    </div>
  );
}
