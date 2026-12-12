import { serializeLibraryQuery } from '../../../shared/query.ts';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery, PostCard } from '../../../shared/types.ts';

/** A link target for the library showing `query`; it works from any page, which `useLibraryQuery`'s setter does not. */
export const libraryLink = (query: LibraryQuery): { pathname: string; search: string } => ({
  pathname: '/',
  search: serializeLibraryQuery(query).toString(),
});

/**
 * A link target for an account's profile: every saved post of it (the All view, so the watched ones too), newest saved
 * first, with no other filter.
 */
export const profileLink = (username: string): { pathname: string; search: string } =>
  libraryLink({ ...DEFAULT_QUERY, view: 'all', owner: username });

/**
 * A link target for one post: `/p/<id>`, the library's own id, never its Instagram code, so following one records no
 * post code in the browser's history (A19). It keeps the library's search string (`search`, as in `useLocation()`),
 * so closing the post returns to the same view.
 */
export const postLink = (post: Pick<PostCard, 'id'>, search: string): { pathname: string; search: string } => ({
  pathname: `/p/${post.id}`,
  search,
});

/** A post key the server reads as an id first (its `isIdLike`): a whole number of 1 or more. */
const POST_ID = /^[1-9]\d{0,14}$/;

/**
 * The library id that the post route's key (`/p/:postKey`) names, or null when it is a shortcode: a link or a
 * bookmark made before A19, or an Instagram path pasted after the dashboard's address. Both open the post.
 */
export const postIdOf = (key: string): number | null => (POST_ID.test(key) ? Number(key) : null);

/**
 * Where the address of a post that has loaded moves to: its id form, with the same search string, when it was
 * opened by another key (a shortcode); null when it is already there.
 */
export const canonicalPostLink = (
  key: string,
  post: Pick<PostCard, 'id'>,
  search: string,
): { pathname: string; search: string } | null => (key === String(post.id) ? null : postLink(post, search));

/** What the ▶ Triage button puts in the history entry it opens: Back (and Esc) then return to the library it was in. */
export type TriageEntry = { fromLibrary: true };

/** A link target for triage over the list `query` describes: a folder or a label opens as a list to work through. */
export const triageLink = (query: LibraryQuery): { pathname: string; search: string } => ({
  pathname: '/triage',
  search: serializeLibraryQuery(query).toString(),
});
