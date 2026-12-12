import type { Database } from 'node:sqlite';
import type { PostDetail } from '../../../shared/types.ts';
import { withTransaction } from '../db/transaction.ts';
import { buildSearchText } from '../text/normalize.ts';
import { NotFoundError, ValidationError } from './errors.ts';
import { ownerPostCount } from './profiles.ts';
import { CARD_COLUMNS, toCard } from './query.ts';
import type { CardRow } from './query.ts';
import { nowSeconds } from './util.ts';

interface DetailRow extends CardRow {
  caption: string;
  owner_name: string | null;
  owner_url: string | null;
  note: string;
  watched_at: number | null;
  removed_at: number | null;
  taken_at: number | null;
  duration_s: number | null;
  carousel_count: number | null;
  download_error: string | null;
  download_bytes: number | null;
  downloaded_at: number | null;
}

const DETAIL_COLUMNS = `${CARD_COLUMNS},
  posts.caption, posts.owner_name, posts.owner_url, posts.note, posts.watched_at, posts.removed_at,
  posts.taken_at, posts.duration_s, posts.carousel_count,
  posts.download_error, posts.download_bytes, posts.downloaded_at`;

/** One post with everything the viewer shows, by numeric id or by shortcode; null when there is none. */
export function getPost(db: Database, idOrShortcode: number | string): PostDetail | null {
  const key = typeof idOrShortcode === 'number' ? 'id' : 'shortcode';
  const row = db.prepare(`SELECT ${DETAIL_COLUMNS} FROM posts WHERE posts.${key} = ?`).get(idOrShortcode) as
    | DetailRow
    | undefined;
  if (!row) return null;
  // Insertion order is the order the tags had in the export, which is also their order in search_text.
  const hashtags = db
    .prepare('SELECT tag FROM post_hashtags WHERE post_id = ? ORDER BY rowid')
    .all(row.id)
    .map((r) => r.tag as string);
  return {
    ...toCard(row),
    caption: row.caption,
    ownerName: row.owner_name,
    ownerUrl: row.owner_url,
    hashtags,
    note: row.note,
    watchedAt: row.watched_at,
    removedAt: row.removed_at,
    takenAt: row.taken_at,
    durationS: row.duration_s,
    carouselCount: row.carousel_count,
    downloadError: row.download_error,
    downloadBytes: row.download_bytes,
    downloadedAt: row.downloaded_at,
    ownerPostCount: ownerPostCount(db, row.owner_username),
  };
}

/**
 * Marks a post watched or unwatched and/or replaces its note, and returns the updated post.
 * Marking watched keeps an existing `watched_at`; a changed note is re-indexed by rebuilding `search_text`.
 */
export function updatePost(
  db: Database,
  id: number,
  patch: { watched?: boolean; note?: string },
  now: number = nowSeconds(),
): PostDetail {
  if (patch.watched !== undefined && typeof patch.watched !== 'boolean')
    throw new ValidationError('watched must be true or false');
  if (patch.note !== undefined && typeof patch.note !== 'string') throw new ValidationError('note must be text');

  return withTransaction(db, () => {
    const post = getPost(db, id);
    if (!post) throw new NotFoundError(`Post ${id} not found`);

    if (patch.watched === true)
      db.prepare('UPDATE posts SET watched_at = ? WHERE id = ? AND watched_at IS NULL').run(now, id);
    else if (patch.watched === false) db.prepare('UPDATE posts SET watched_at = NULL WHERE id = ?').run(id);

    if (patch.note !== undefined && patch.note !== post.note) {
      const searchText = buildSearchText({
        caption: post.caption,
        ownerUsername: post.ownerUsername,
        ownerName: post.ownerName,
        hashtags: post.hashtags,
        note: patch.note,
      });
      db.prepare('UPDATE posts SET note = ?, note_updated_at = ?, search_text = ? WHERE id = ?').run(
        patch.note,
        now,
        searchText,
        id,
      );
    }
    return getPost(db, id) as PostDetail;
  });
}
