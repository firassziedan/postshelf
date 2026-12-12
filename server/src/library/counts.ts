import type { Database } from 'node:sqlite';
import type { SidebarCounts } from '../../../shared/types.ts';
import { DOWNLOADED } from './query.ts';

// Each count reads one index only (no table rows), so the sidebar stays cheap on a library of tens of thousands.
// The downloaded ones are found through the partial index posts_download (see DOWNLOADED in query.ts for why the
// extra term is there), so only the few downloaded rows are read, for their sizes. These count every post, the
// trashed ones too: TRASHED_COUNTS counts those apart, through the partial index posts_trashed, and they are
// subtracted, so the views' numbers leave the Trash out without a count reading every row to look at trashed_at.
const POST_COUNTS = `SELECT (SELECT count(*) FROM posts) AS total,
                            (SELECT count(watched_at) FROM posts) AS watched,
                            (SELECT count(removed_at) FROM posts) AS removed,
                            (SELECT count(*) FROM posts WHERE ${DOWNLOADED}) AS downloaded,
                            (SELECT coalesce(sum(download_bytes), 0) FROM posts WHERE ${DOWNLOADED}) AS downloaded_bytes`;

const TRASHED_COUNTS = `SELECT count(*) AS total, count(watched_at) AS watched, count(removed_at) AS removed,
                               count(CASE WHEN download_state = 'done' THEN 1 END) AS downloaded,
                               coalesce(sum(CASE WHEN download_state = 'done' THEN download_bytes END), 0) AS downloaded_bytes
                        FROM posts WHERE trashed_at IS NOT NULL`;

// The removed posts not yet watched (and not trashed), which Unwatched leaves out. Found through posts_removed, so only
// the removed rows are read.
const REMOVED_UNWATCHED = `SELECT count(*) AS n FROM posts
                           WHERE removed_at IS NOT NULL AND watched_at IS NULL AND trashed_at IS NULL`;

type PostCounts = { total: number; watched: number; removed: number; downloaded: number; downloaded_bytes: number };

/** Per-id counts of the posts not in the Trash, with a 0 for every row of `owner` that has no members. */
function memberCounts(db: Database, owner: 'labels' | 'folders'): Record<number, number> {
  const [link, key] = owner === 'labels' ? ['post_labels', 'label_id'] : ['folder_posts', 'folder_id'];
  const rows = db
    .prepare(
      `SELECT o.id AS id, count(l.post_id) AS n FROM ${owner} o LEFT JOIN ${link} l ON l.${key} = o.id GROUP BY o.id`,
    )
    .all() as { id: number; n: number }[];
  const counts: Record<number, number> = {};
  for (const { id, n } of rows) counts[id] = n;
  // The trashed members, found from the few trashed posts (posts_trashed), not by looking up every member's post.
  const trashed = db
    .prepare(
      `SELECT l.${key} AS id, count(*) AS n FROM posts JOIN ${link} l ON l.post_id = posts.id
       WHERE posts.trashed_at IS NOT NULL GROUP BY l.${key}`,
    )
    .all() as { id: number; n: number }[];
  for (const { id, n } of trashed) counts[id] = (counts[id] ?? 0) - n;
  return counts;
}

/**
 * The numbers beside the sidebar's views, labels and folders. Views match the library's own:
 * `unwatched` is every post without a watched_at that is still on Instagram, `removed` overlaps `watched`. None of them counts
 * a post in the Trash; `trashed` is how many are.
 */
export function getSidebarCounts(db: Database): SidebarCounts {
  const all = db.prepare(POST_COUNTS).get() as PostCounts;
  const trash = db.prepare(TRASHED_COUNTS).get() as PostCounts;
  const total = all.total - trash.total;
  const watched = all.watched - trash.watched;
  const removedUnwatched = (db.prepare(REMOVED_UNWATCHED).get() as { n: number }).n;
  return {
    total,
    unwatched: total - watched - removedUnwatched,
    watched,
    removed: all.removed - trash.removed,
    downloaded: all.downloaded - trash.downloaded,
    downloadedBytes: all.downloaded_bytes - trash.downloaded_bytes,
    trashed: trash.total,
    labels: memberCounts(db, 'labels'),
    folders: memberCounts(db, 'folders'),
  };
}
