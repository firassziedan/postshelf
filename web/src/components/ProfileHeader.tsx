import { Link } from 'react-router';
import type { LibraryQuery } from '../../../shared/types.ts';
import { useProfile } from '../api/hooks.ts';
import { libraryLink } from '../lib/libraryLink.ts';
import { ExternalIcon, XIcon } from './icons.tsx';
import { ProfileAvatar } from './ProfileAvatar.tsx';

/** The account's page on Instagram. */
export const instagramProfileUrl = (username: string): string =>
  `https://www.instagram.com/${encodeURIComponent(username)}/`;

const action =
  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-muted hover:bg-raised hover:text-fg tap-target';

/**
 * The top of a profile (the library narrowed to one account, `query.owner`): who it is, how many of its posts are saved
 * and watched, a link to it on Instagram, and a way out to the library as it was without the account.
 */
export function ProfileHeader({ query, owner }: { query: LibraryQuery; owner: string }) {
  const profile = useProfile(owner).data;
  const counts = profile
    ? `${profile.count.toLocaleString()} saved · ${profile.watched.toLocaleString()} watched`
    : ' '; // keeps the line's height while it loads

  return (
    <section
      aria-label={`Profile of @${owner}`}
      className="flex shrink-0 items-center gap-3 border-b border-line bg-surface/60 ps-4 pe-4 py-3 md:ps-5 md:pe-5"
    >
      <ProfileAvatar username={owner} className="size-11 text-lg" />
      <div className="flex min-w-0 flex-col">
        <h2 className="truncate text-base font-semibold text-fg">
          <bdi dir="auto">{profile?.name ?? `@${owner}`}</bdi>
        </h2>
        <p className="truncate text-xs text-muted">
          {profile?.name && (
            <>
              <bdi>@{owner}</bdi>
              {' · '}
            </>
          )}
          <span className="tabular-nums">{counts}</span>
        </p>
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-2">
        <a href={instagramProfileUrl(owner)} target="_blank" rel="noopener noreferrer" title="Open on Instagram" className={action}>
          <ExternalIcon className="size-4" />
          <span className="max-md:sr-only">Open on Instagram</span>
          <span className="sr-only">(opens in a new tab)</span>
        </a>
        <Link to={libraryLink({ ...query, owner: null })} aria-label="Close profile" title="Close profile" className={`${action} px-2`}>
          <XIcon className="size-4" />
        </Link>
      </div>
    </section>
  );
}
