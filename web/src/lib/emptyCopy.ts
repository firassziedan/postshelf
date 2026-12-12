import type { LibraryQuery, LibraryView } from '../../../shared/types.ts';

/** What an empty view says when nothing narrows it. */
export const EMPTY_VIEW: Record<LibraryView, string> = {
  unwatched: 'Nothing left to watch. You are all caught up.',
  watched: 'Posts you mark as watched show up here.',
  removed: 'No saved post has been removed from Instagram.',
  downloaded: 'Posts you download show up here.',
  all: 'Nothing saved yet. Import your export on the Import page.',
  trash: 'Posts you put in the Trash show up here, to restore. Nothing is ever deleted from them.',
};

/** The views by the names the sidebar gives them. */
const VIEW_NAME: Record<LibraryView, string> = {
  unwatched: 'Unwatched',
  watched: 'Watched',
  removed: 'Removed from Instagram',
  downloaded: 'Downloaded',
  all: 'All',
  trash: 'Trash',
};

/**
 * The empty state's words. The detail is `lead`, then the search (when there is one, to be shown quoted and isolated
 * for its own direction: an Arabic search in an English sentence), then `tail`. `showAll` names the button that looks
 * in every post with the same search and filters, offered when the view itself narrows the list: a post searched for
 * is often one already watched, so the default Unwatched view has none. Null when there is nothing wider to look in.
 */
export type EmptyCopy = { title: string; lead: string; search: string | null; tail: string; showAll: string | null };

/** Whether a filter other than the search narrows the list (the kinds, accounts, dates, a label or a folder). */
const otherFilters = (q: LibraryQuery): boolean =>
  q.kinds.length > 0 || q.labelIds.length > 0 || q.folderId !== null || q.savedFrom !== null || q.savedTo !== null || q.isPrivate !== null;

/** What the library says when `query` matches no post; `filtered` is whether anything besides the view narrows it. */
export function emptyCopy(query: LibraryQuery, filtered: boolean): EmptyCopy {
  if (!filtered)
    return {
      title: query.view === 'unwatched' ? 'All caught up' : 'No posts match',
      lead: EMPTY_VIEW[query.view],
      search: null,
      tail: '',
      showAll: null,
    };
  const where = query.view === 'all' ? '' : ` in ${VIEW_NAME[query.view]}`;
  const search = query.q === '' ? null : query.q;
  const others = otherFilters(query);
  return {
    title: 'No posts match',
    lead: search === null ? `Nothing${where} fits all of these filters.` : `Nothing${where} matches `,
    search,
    tail: search === null ? '' : others ? ' with these filters.' : '.',
    showAll: query.view === 'all' ? null : search === null ? 'Look in all posts' : 'Search all posts',
  };
}
