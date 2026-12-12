import { useDeferredValue, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PROFILE_MIN_POSTS } from '../../../shared/types.ts';
import { useProfiles } from '../api/hooks.ts';
import { AppShell } from '../components/AppShell.tsx';
import { fieldClass } from '../components/FilterPanel.tsx';
import { SearchIcon } from '../components/icons.tsx';
import { ProfileAvatar } from '../components/ProfileAvatar.tsx';
import { Sidebar } from '../components/Sidebar.tsx';
import { profileLink } from '../lib/libraryLink.ts';
import { searchProfiles } from '../lib/profileSearch.ts';
import type { ProfileSort } from '../lib/profileSearch.ts';
import { errorMessage } from '../queryClient.ts';

/** Cards shown at first, and how many more each Show more adds: thousands of profiles are not all laid out at once. */
const STEP = 240;

const SORTS: { value: ProfileSort; name: string }[] = [
  { value: 'most', name: 'Most saved' },
  { value: 'az', name: 'A–Z' },
];

/**
 * Every account the user saved at least {@link PROFILE_MIN_POSTS} posts from, as cards to search and sort; each opens
 * that account's profile in the library.
 */
export function ProfilesPage() {
  const list = useProfiles();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<ProfileSort>('most');
  const [shown, setShown] = useState(STEP);
  // Typing stays quick while thousands of names are folded and matched behind it.
  const deferred = useDeferredValue(search);
  const found = useMemo(() => searchProfiles(list.data?.profiles ?? [], deferred, sort), [list.data, deferred, sort]);
  const total = list.data?.total;

  return (
    <AppShell sidebar={<Sidebar />}>
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 ps-4 pe-4 py-6 md:ps-6 md:pe-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Profiles</h1>
          <p className="text-sm text-muted">
            {total === undefined
              ? 'The accounts you saved the most from.'
              : `${total.toLocaleString()} ${total === 1 ? 'account' : 'accounts'} you saved ${PROFILE_MIN_POSTS} or more posts from.`}
          </p>
        </header>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 flex-1 basis-60">
            <span className="sr-only">Search profiles</span>
            <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input
              type="search"
              dir="auto"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setShown(STEP);
              }}
              placeholder="Search by name or @username"
              className={`${fieldClass} w-full ps-9 pe-3`}
            />
          </label>
          <div role="group" aria-label="Sort profiles" className="flex gap-1 rounded-lg bg-raised/70 p-1">
            {SORTS.map(({ value, name }) => (
              <button
                key={value}
                type="button"
                aria-pressed={sort === value}
                onClick={() => {
                  setSort(value);
                  setShown(STEP);
                }}
                className="h-7 rounded-md px-3 text-sm font-medium text-muted hover:text-fg aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-pop"
              >
                {name}
              </button>
            ))}
          </div>
        </div>

        {/* Always there, so that what a search finds (or that it finds none) is announced as it changes. */}
        <p aria-live="polite" className="text-xs text-muted empty:hidden">
          {list.data && deferred.trim() !== ''
            ? `${found.length.toLocaleString()} ${found.length === 1 ? 'profile matches' : 'profiles match'}`
            : ''}
        </p>
        {list.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/60 bg-danger/10 ps-4 pe-4 py-2 text-sm">
            <span className="wrap-anywhere">Could not load the profiles: {errorMessage(list.error)}</span>
            <button type="button" onClick={() => void list.refetch()} className="rounded-lg border border-line px-3 py-1 font-medium hover:bg-raised">
              Try again
            </button>
          </div>
        ) : list.isPending ? (
          <p className="text-sm text-muted">Loading profiles…</p>
        ) : found.length === 0 ? (
          <p className="text-sm text-muted">
            {total === 0
              ? `No account has ${PROFILE_MIN_POSTS} saved posts yet.`
              : <>No profile matches “<bdi dir="auto">{deferred}</bdi>”.</>}
          </p>
        ) : (
          <>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2">
              {found.slice(0, shown).map(({ username, name, count }) => (
                <li key={username}>
                  <Link
                    to={profileLink(username)}
                    className="flex min-w-0 items-center gap-3 rounded-xl border border-line bg-surface ps-3 pe-3 py-2.5 hover:border-accent/40 hover:bg-accent/5"
                  >
                    <ProfileAvatar username={username} className="size-10 text-base" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      {/* Sized to the text (not the card's width), so an Arabic name sits at the start like the rest. */}
                      <bdi dir="auto" className="max-w-full self-start truncate text-sm font-medium text-fg">
                        {name ?? `@${username}`}
                      </bdi>
                      {name !== null && <bdi className="max-w-full self-start truncate text-xs text-muted">@{username}</bdi>}
                    </span>
                    <span className="shrink-0 text-end text-xs tabular-nums text-muted">
                      <span className="block text-sm font-semibold text-fg">{count.toLocaleString()}</span>
                      {count === 1 ? 'post' : 'posts'}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {found.length > shown && (
              <button
                type="button"
                onClick={() => setShown((n) => n + STEP)}
                className="self-center rounded-lg border border-line px-4 py-2 text-sm font-medium text-muted hover:bg-raised hover:text-fg"
              >
                Show more ({(found.length - shown).toLocaleString()} left)
              </button>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
