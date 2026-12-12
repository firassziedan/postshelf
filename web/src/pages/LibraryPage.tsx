import { useCallback, useRef } from 'react';
import { useParams } from 'react-router';
import type { LibraryQuery } from '../../../shared/types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { LibraryGrid } from '../components/LibraryGrid.tsx';
import { LibraryList } from '../components/LibraryList.tsx';
import { PostPopup } from '../components/PostPopup.tsx';
import { ProfileHeader } from '../components/ProfileHeader.tsx';
import { ProgressStrip } from '../components/ProgressStrip.tsx';
import { Sidebar } from '../components/Sidebar.tsx';
import { TopBar } from '../components/TopBar.tsx';
import { useLayout } from '../state/useLayout.ts';
import { useLibraryQuery } from '../state/useLibraryQuery.ts';
import type { RevealPost } from '../state/useRevealPost.ts';

/** Whether anything besides the view, the sort and the grouping narrows the list (a grouping narrows nothing). */
const isFiltered = (q: LibraryQuery): boolean =>
  q.q !== '' ||
  q.kinds.length > 0 ||
  q.labelIds.length > 0 ||
  q.folderId !== null ||
  q.savedFrom !== null ||
  q.savedTo !== null ||
  q.isPrivate !== null ||
  q.owner !== null;

/**
 * The home screen: the saved posts as a grid (or list), narrowed by the sidebar and the top bar. It stays
 * mounted across `/` and `/p/:postKey`, so a post opens over the grid (in {@link PostPopup}) without the
 * grid being rebuilt, and closing it leaves the grid's scroll position as it was (unless the popup stepped on
 * to other posts: the grid then scrolls to the last one shown).
 */
export function LibraryPage() {
  // A post's id (A19), or its shortcode in a link made before.
  const { postKey } = useParams();
  const [query, setQuery] = useLibraryQuery();
  const [layout, setLayout] = useLayout();
  const filtered = isFiltered(query);
  // The grid or list says here how to scroll to a post; the popup asks when it closes on another post.
  const revealRef = useRef<RevealPost | null>(null);
  const clearFilters = useCallback(
    () => setQuery({ q: '', kinds: [], labelIds: [], folderId: null, savedFrom: null, savedTo: null, isPrivate: null, owner: null }),
    [setQuery],
  );
  // A search or filter that finds nothing in a narrower view can look in every post with the same search kept.
  const showAll = useCallback(() => setQuery({ view: 'all' }), [setQuery]);
  const onShowAll = query.view === 'all' ? undefined : showAll;

  return (
    <AppShell
      sidebar={<Sidebar />}
      topBar={
        <TopBar
          query={query}
          setQuery={setQuery}
          layout={layout}
          onLayoutChange={setLayout}
          onClearFilters={clearFilters}
        />
      }
    >
      <div className="absolute inset-0 flex flex-col">
        {/* The page's title for a screen reader's headings list (the group headers are h2): the design shows none. */}
        <h1 className="sr-only">Saved posts</h1>
        {query.owner !== null && <ProfileHeader query={query} owner={query.owner} />}
        <ProgressStrip query={query} />
        <div className="relative min-h-0 flex-1">
          {layout === 'grid' ? (
            <LibraryGrid
              query={query}
              filtered={filtered}
              onClearFilters={clearFilters}
              onShowAll={onShowAll}
              revealRef={revealRef}
            />
          ) : (
            <LibraryList
              query={query}
              filtered={filtered}
              onClearFilters={clearFilters}
              onShowAll={onShowAll}
              revealRef={revealRef}
            />
          )}
        </div>
      </div>
      {postKey !== undefined && <PostPopup postKey={postKey} revealRef={revealRef} />}
    </AppShell>
  );
}
