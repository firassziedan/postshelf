import { DEFAULT_QUERY } from './types.ts';
import type { LibraryGroup, LibraryQuery, LibrarySort, LibraryView, PostKind } from './types.ts';

export const VIEWS: readonly LibraryView[] = ['unwatched', 'watched', 'all', 'removed', 'downloaded', 'trash'];
export const SORTS: readonly LibrarySort[] = ['saved_desc', 'saved_asc', 'owner_asc'];
export const KINDS: readonly PostKind[] = ['reel', 'post', 'tv'];
export const GROUPINGS: readonly LibraryGroup[] = [
  'none',
  'saved_day',
  'saved_week',
  'saved_month',
  'saved_year',
  'posted_month',
  'posted_year',
  'account',
  'type',
  'watched',
  'status',
];

const oneOf = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.find((a) => a === value) ?? fallback;

const toInt = (value: string | null): number | null =>
  value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;

const toId = (value: string | null): number | null => {
  const n = toInt(value);
  return n !== null && n > 0 ? n : null;
};

/** `private=1` and `private=0` are the two filters; anything else, or nothing, is no filter. */
const toPrivate = (value: string | null): boolean | null => (value === '1' ? true : value === '0' ? false : null);

/** The longest account name a query keeps; a longer one names no account and is no filter. */
export const MAX_OWNER_LENGTH = 200;

/**
 * `account=<username>` is the profile filter; an empty or overlong value is no filter. Instagram usernames are
 * lower-case (the library stores them so), and a link typed as `account=ChefAli` finds them too.
 */
const toOwner = (value: string | null): string | null =>
  value !== null && value !== '' && value.length <= MAX_OWNER_LENGTH ? value.toLowerCase() : null;

/** Reads a library query from URL parameters; missing or invalid values become the defaults. */
export function parseLibraryQuery(p: URLSearchParams): LibraryQuery {
  const kinds = (p.get('kinds') ?? '')
    .split(',')
    .filter((k): k is PostKind => KINDS.some((a) => a === k));
  const labelIds = (p.get('labels') ?? '').split(',').map(toId);
  return {
    view: oneOf(VIEWS, p.get('view'), DEFAULT_QUERY.view),
    q: p.get('q') ?? DEFAULT_QUERY.q,
    kinds: [...new Set(kinds)],
    labelIds: [...new Set(labelIds.filter((id) => id !== null))],
    folderId: toId(p.get('folder')),
    savedFrom: toInt(p.get('from')),
    savedTo: toInt(p.get('to')),
    isPrivate: toPrivate(p.get('private')),
    owner: toOwner(p.get('account')),
    sort: oneOf(SORTS, p.get('sort'), DEFAULT_QUERY.sort),
    group: oneOf(GROUPINGS, p.get('group'), DEFAULT_QUERY.group),
  };
}

/** The inverse of {@link parseLibraryQuery}: fields still at their default are left out. */
export function serializeLibraryQuery(q: LibraryQuery): URLSearchParams {
  const p = new URLSearchParams();
  if (q.view !== DEFAULT_QUERY.view) p.set('view', q.view);
  if (q.q !== DEFAULT_QUERY.q) p.set('q', q.q);
  if (q.kinds.length > 0) p.set('kinds', q.kinds.join(','));
  if (q.labelIds.length > 0) p.set('labels', q.labelIds.join(','));
  if (q.folderId !== null) p.set('folder', String(q.folderId));
  if (q.savedFrom !== null) p.set('from', String(q.savedFrom));
  if (q.savedTo !== null) p.set('to', String(q.savedTo));
  if (q.isPrivate !== null) p.set('private', q.isPrivate ? '1' : '0');
  if (q.owner !== null) p.set('account', q.owner);
  if (q.sort !== DEFAULT_QUERY.sort) p.set('sort', q.sort);
  if (q.group !== DEFAULT_QUERY.group) p.set('group', q.group);
  return p;
}

/**
 * One key per filter, for what is remembered per filter (triage's resume position): {@link serializeLibraryQuery} with
 * the kinds and labels sorted, so `labels=3,1` and `labels=1,3`, which show the same posts, share it.
 */
export function normalizedQueryKey(q: LibraryQuery): string {
  const kinds = [...q.kinds].sort();
  const labelIds = [...q.labelIds].sort((a, b) => a - b);
  return serializeLibraryQuery({ ...q, kinds, labelIds }).toString();
}
