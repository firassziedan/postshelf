import type { Database } from 'node:sqlite';
import type {
  DownloadState,
  IgStatus,
  LibraryGroup,
  LibraryQuery,
  PostCard,
  PostIds,
  PostKind,
} from '../../../shared/types.ts';
import { ValidationError } from './errors.ts';
import { GROUP_VALUE, groupRows } from './grouping.ts';
import type { GroupOptions, GroupRow } from './grouping.ts';
import { buildSearchConditions, MAX_CONDITIONS } from './search.ts';

type Param = string | number;

// The partial index posts_download only covers download_state <> 'none', and SQLite uses it only when the query
// states that too: without the first term, 'done' would scan every post instead of seeking the few downloaded ones.
export const DOWNLOADED = "posts.download_state <> 'none' AND posts.download_state = 'done'";

/**
 * Not in the Trash: every view but Trash has it. Nearly every post passes, so the unary plus keeps SQLite from
 * building a plan around it (posts_trashed cannot serve it anyway, holding only the trashed posts).
 */
export const NOT_TRASHED = '+posts.trashed_at IS NULL';

// Most posts are unwatched, so the unary plus keeps SQLite from choosing the watched_at index for it:
// that plan reads (and sorts) every unwatched row, while the saved_at index stops after one page.
// The Trash view is the one that reads posts_trashed: the few trashed posts, whatever else is asked.
// Unwatched leaves out the posts removed from Instagram: they have their own view, and most cannot play any more.
// The plus on removed_at keeps posts_removed out of the plan for the same reason as watched_at's.
const VIEW_CONDITIONS: Record<LibraryQuery['view'], string> = {
  unwatched: `+posts.watched_at IS NULL AND +posts.removed_at IS NULL AND ${NOT_TRASHED}`,
  watched: `posts.watched_at IS NOT NULL AND ${NOT_TRASHED}`,
  removed: `posts.removed_at IS NOT NULL AND ${NOT_TRASHED}`,
  downloaded: `${DOWNLOADED} AND ${NOT_TRASHED}`,
  all: NOT_TRASHED,
  trash: 'posts.trashed_at IS NOT NULL',
};

// ORDER BY terms always end in the id so pages never overlap or skip rows that tie.
const SORTS: Record<LibraryQuery['sort'], string> = {
  saved_desc: 'posts.saved_at DESC, posts.id DESC',
  saved_asc: 'posts.saved_at ASC, posts.id ASC',
  owner_asc:
    'posts.owner_username IS NULL, lower(posts.owner_username), posts.saved_at DESC, posts.id DESC',
};

const orderBy = (q: LibraryQuery): string => SORTS[q.sort];

/**
 * The WHERE clause for a library query over `posts`; every value is a bound parameter.
 * An unknown view or sort throws (own keys only, so '__proto__' or 'toString' are unknown too), and so does a
 * private filter that is not true, false or null: a query that fell back to "all posts" would make a bulk action
 * over it change far more than the user selected.
 */
function buildWhere(
  q: LibraryQuery,
  excludeIds: readonly number[] = [],
  withTrashed = false,
): { where: string; params: Param[] } {
  if (!Object.hasOwn(VIEW_CONDITIONS, q.view)) throw new ValidationError(`Unknown view: ${String(q.view)}`);
  if (!Object.hasOwn(SORTS, q.sort)) throw new ValidationError(`Unknown sort: ${String(q.sort)}`);
  const isPrivate = q.isPrivate ?? null;
  if (isPrivate !== null && typeof isPrivate !== 'boolean')
    throw new ValidationError(`Unknown private filter: ${String(isPrivate)}`);
  const owner = q.owner ?? null;
  if (owner !== null && (typeof owner !== 'string' || owner === ''))
    throw new ValidationError(`Unknown account filter: ${String(owner)}`);
  const conditions: string[] = [];
  const params: Param[] = [];

  // `withTrashed` (the server's own use, never a request's) reads view 'all' as every post, the Trash included.
  const view = withTrashed && q.view === 'all' ? null : VIEW_CONDITIONS[q.view];
  if (view) conditions.push(view);
  if (q.kinds.length > 0) {
    conditions.push(`posts.kind IN (${q.kinds.map(() => '?').join(', ')})`);
    params.push(...q.kinds);
  }
  for (const labelId of q.labelIds.slice(0, MAX_CONDITIONS)) {
    conditions.push(
      'EXISTS (SELECT 1 FROM post_labels pl WHERE pl.post_id = posts.id AND pl.label_id = ?)',
    );
    params.push(labelId);
  }
  if (q.folderId !== null) {
    conditions.push(
      'EXISTS (SELECT 1 FROM folder_posts fp WHERE fp.post_id = posts.id AND fp.folder_id = ?)',
    );
    params.push(q.folderId);
  }
  if (q.savedFrom !== null) {
    conditions.push('posts.saved_at >= ?');
    params.push(q.savedFrom);
  }
  if (q.savedTo !== null) {
    conditions.push('posts.saved_at <= ?');
    params.push(q.savedTo);
  }
  // A post whose account's privacy is not known yet (NULL) matches neither side.
  if (isPrivate !== null) {
    conditions.push('posts.owner_is_private = ?');
    params.push(isPrivate ? 1 : 0);
  }
  // Exactly as stored (usernames are kept lower-case), so the posts_owner index finds them.
  if (owner !== null) {
    conditions.push('posts.owner_username = ?');
    params.push(owner);
  }
  const search = buildSearchConditions(q.q);
  conditions.push(...search.sql);
  params.push(...search.params);
  if (excludeIds.length > 0) {
    // One JSON array, not an id per placeholder, keeps thousands of ids under SQLite's variable limit.
    conditions.push('posts.id NOT IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(excludeIds));
  }

  return { where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

export interface CardRow {
  id: number;
  shortcode: string;
  url: string;
  kind: PostKind;
  owner_username: string | null;
  caption_preview: string;
  saved_at: number;
  watched: number;
  removed: number;
  has_note: number;
  label_ids: string | null;
  folder_ids: string | null;
  thumb_version: number | null;
  download_state: DownloadState;
  ig_status: IgStatus;
  owner_is_private: number | null;
  media_type: number | null;
}

const ascending = (a: number, b: number) => a - b;
const toIds = (concat: string | null): number[] =>
  concat === null ? [] : concat.split(',').map(Number).sort(ascending);

export const CARD_COLUMNS = `
  posts.id, posts.shortcode, posts.url, posts.kind, posts.owner_username, posts.saved_at,
  substr(posts.caption, 1, 140) AS caption_preview,
  posts.watched_at IS NOT NULL AS watched,
  posts.removed_at IS NOT NULL AS removed,
  posts.note <> '' AS has_note,
  (SELECT group_concat(label_id) FROM post_labels WHERE post_id = posts.id) AS label_ids,
  (SELECT group_concat(folder_id) FROM folder_posts WHERE post_id = posts.id) AS folder_ids,
  CASE WHEN posts.thumb_path IS NOT NULL THEN posts.enriched_at END AS thumb_version,
  posts.download_state, posts.ig_status, posts.owner_is_private, posts.media_type`;

export function toCard(row: CardRow): PostCard {
  return {
    id: row.id,
    shortcode: row.shortcode,
    url: row.url,
    kind: row.kind,
    ownerUsername: row.owner_username,
    captionPreview: row.caption_preview,
    savedAt: row.saved_at,
    watched: row.watched === 1,
    removed: row.removed === 1,
    hasNote: row.has_note === 1,
    labelIds: toIds(row.label_ids),
    folderIds: toIds(row.folder_ids),
    thumbVersion: row.thumb_version,
    downloadState: row.download_state,
    igStatus: row.ig_status,
    isPrivate: row.owner_is_private === null ? null : row.owner_is_private === 1,
    mediaType: row.media_type === 1 || row.media_type === 2 || row.media_type === 8 ? row.media_type : null,
  };
}

/**
 * One page of the library for a query, plus the total number of matching posts.
 * The page's ids are chosen first, so card columns and the label/folder subqueries are only
 * computed for the rows that are returned, not for every post that matches.
 */
export function listPosts(
  db: Database,
  q: LibraryQuery,
  offset: number,
  limit: number,
): { total: number; items: PostCard[] } {
  const { where, params } = buildWhere(q);
  const { n } = db.prepare(`SELECT count(*) AS n FROM posts ${where}`).get(...params) as {
    n: number;
  };
  const pageIds = (
    db
      .prepare(`SELECT posts.id FROM posts ${where} ORDER BY ${orderBy(q)} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as { id: number }[]
  ).map((r) => r.id);
  return { total: n, items: cardsByIds(db, pageIds) };
}

/** The cards of the posts `ids`, in that order; ids with no post (any more) are left out. */
export function cardsByIds(db: Database, ids: readonly number[]): PostCard[] {
  if (ids.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT ${CARD_COLUMNS} FROM json_each(?) AS page CROSS JOIN posts ON posts.id = page.value`,
    )
    .all(JSON.stringify(ids)) as unknown as CardRow[];
  const cards = new Map(rows.map((row) => [row.id, toCard(row)]));
  return ids.flatMap((id) => cards.get(id) ?? []);
}

/**
 * Ids of every post matching a query, in the query's sort order, minus `excludeIds`.
 * Evaluated against the database as it is now, so "select all" acts on the live result.
 */
export function selectPostIds(
  db: Database,
  q: LibraryQuery,
  excludeIds: readonly number[] = [],
  withTrashed = false,
): number[] {
  const { sql, params } = listIdsQuery(q, excludeIds, 'none', withTrashed);
  const rows = db.prepare(sql).all(...params) as { id: number }[];
  return rows.map((r) => r.id);
}

/**
 * The SQL (and its parameters) that reads a query's whole list in sort order: every matching id, and with a `group`
 * that grouping's value too (`q.group` is not read, so a bulk action over a grouped list still reads ids alone). It
 * runs on every list or filter change, so tests pin its plan: it reads the covering index posts_list (migration v5),
 * never the posts' rows.
 */
export function listIdsQuery(
  q: LibraryQuery,
  excludeIds: readonly number[] = [],
  group: LibraryGroup = 'none',
  withTrashed = false,
): { sql: string; params: Param[] } {
  if (group !== 'none' && !Object.hasOwn(GROUP_VALUE, group))
    throw new ValidationError(`Unknown grouping: ${String(group)}`);
  const { where, params } = buildWhere(q, excludeIds, withTrashed);
  const value = group === 'none' ? '' : `, ${GROUP_VALUE[group]} AS value`;
  return { sql: `SELECT posts.id${value} FROM posts ${where} ORDER BY ${orderBy(q)}`, params };
}

/**
 * The list a query shows (`GET /api/posts/ids`): its ids, and when it is grouped, in group order with its groups (see
 * grouping.ts). A grouped list is one read of the id and the grouping's value for every matching post, in sort order.
 */
export function selectListIds(db: Database, q: LibraryQuery, options: GroupOptions, withTrashed = false): PostIds {
  const group = q.group ?? 'none';
  if (group === 'none') return { ids: selectPostIds(db, q, [], withTrashed) };
  const { sql, params } = listIdsQuery(q, [], group, withTrashed);
  const rows = db.prepare(sql).all(...params) as unknown as GroupRow[];
  return groupRows(rows, group, q.sort, options);
}
