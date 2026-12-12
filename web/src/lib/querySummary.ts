import { KINDS } from '../../../shared/query.ts';
import type { Folder, Label, LibraryQuery, LibrarySort, LibraryView, PostKind } from '../../../shared/types.ts';

const VIEW_NAMES: Record<LibraryView, string> = {
  unwatched: 'Unwatched',
  watched: 'Watched',
  all: 'All posts',
  downloaded: 'Downloaded',
  removed: 'Removed from Instagram',
  trash: 'Trash',
};
const SORT_NAMES: Record<LibrarySort, string> = {
  saved_desc: 'newest saved first',
  saved_asc: 'oldest saved first',
  owner_asc: 'accounts A–Z',
};
const KIND_NAMES: Record<PostKind, string> = { reel: 'Reels', post: 'Posts', tv: 'IGTV' };
const AND = new Intl.ListFormat('en', { type: 'conjunction' });

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString();

/**
 * What list `query` describes, in words, as parts to show one after the other (`Unwatched · newest saved first`): the
 * view, then each filter in effect (the account, the folder, the labels, the kinds, the search, the accounts' privacy, the saved
 * dates), then the order. Each part is its own string, so each can be laid out in its own direction: an Arabic folder
 * name next to an Arabic label must not trade places with it. `folders` and `labels` name the ones the query holds.
 */
export function querySummary(query: LibraryQuery, names: { folders?: readonly Folder[]; labels?: readonly Label[] }): string[] {
  const parts = [VIEW_NAMES[query.view]];
  if (query.owner !== null) parts.push(`@${query.owner}`);
  if (query.folderId !== null) {
    const folder = names.folders?.find((f) => f.id === query.folderId);
    parts.push(`${folder?.emoji ?? '📁'} ${folder?.name ?? 'a folder'}`);
  }
  for (const id of query.labelIds) parts.push(names.labels?.find((l) => l.id === id)?.name ?? 'a label');
  if (query.kinds.length > 0) parts.push(AND.format(KINDS.filter((k) => query.kinds.includes(k)).map((k) => KIND_NAMES[k])));
  if (query.q !== '') parts.push(`search “${query.q}”`);
  if (query.isPrivate !== null) parts.push(query.isPrivate ? 'private accounts only' : 'public accounts only');
  const { savedFrom: from, savedTo: to } = query;
  if (from !== null && to !== null) parts.push(`saved ${day(from)} – ${day(to)}`);
  else if (from !== null) parts.push(`saved since ${day(from)}`);
  else if (to !== null) parts.push(`saved until ${day(to)}`);
  parts.push(SORT_NAMES[query.sort]);
  return parts;
}
