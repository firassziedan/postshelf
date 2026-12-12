import { Link, NavLink } from 'react-router';
import type { LibraryQuery } from '../../../shared/types.ts';
import { useProfiles } from '../api/hooks.ts';
import { libraryLink, profileLink } from '../lib/libraryLink.ts';
import { UsersIcon } from './icons.tsx';
import { ProfileAvatar } from './ProfileAvatar.tsx';
import { Heading } from './SidebarCollections.tsx';
import { countClass, rowClass } from './sidebarStyles.ts';

/** How many profiles the sidebar lists; the Profiles page has all of them. */
export const SIDEBAR_PROFILES = 10;

/**
 * The accounts saved from most, each a link to its profile (the library narrowed to it), and a row for the Profiles
 * page with how many there are in all. Shown once there is at least one profile.
 */
export function ProfileSection({ query, inLibrary }: { query: LibraryQuery; inLibrary: boolean }) {
  const list = useProfiles(SIDEBAR_PROFILES).data;
  if (!list || list.total === 0) return null;

  return (
    <section aria-label="Profiles">
      <Heading>Profiles</Heading>
      <ul className="flex flex-col gap-0.5">
        {list.profiles.map(({ username, name, count }) => {
          const active = inLibrary && query.owner === username;
          return (
            <li key={username}>
              <Link
                // The profile in effect is left by its own row, as a folder's is.
                to={active ? libraryLink({ ...query, owner: null }) : profileLink(username)}
                aria-current={active ? 'true' : undefined}
                title={name ? `${name} (@${username})` : `@${username}`}
                className={rowClass(active)}
              >
                <ProfileAvatar username={username} />
                <bdi className="min-w-0 truncate">@{username}</bdi>
                <span className={countClass}>{count.toLocaleString()}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <NavLink to="/profiles" end className={({ isActive }) => rowClass(isActive)}>
            <UsersIcon className="size-4 text-muted" />
            <span className="truncate">All profiles</span>
            <span className={countClass}>{list.total.toLocaleString()}</span>
          </NavLink>
        </li>
      </ul>
    </section>
  );
}
