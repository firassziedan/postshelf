import type { Database } from 'node:sqlite';
import { normalizedQueryKey } from '../../../shared/query.ts';
import type { LibraryQuery, TriageResume } from '../../../shared/types.ts';
import { NotFoundError } from './errors.ts';
import type { GroupOptions } from './grouping.ts';
import { selectListIds } from './query.ts';

// Triage remembers where the user stopped, per filter (spec §8.5): the last post it showed for each normalized library
// query (see normalizedQueryKey), in `triage_positions`. A post deleted from the library takes its positions with it
// (ON DELETE CASCADE).

/** Remembers `postId` as the post triage showed last for the filter `queryKey`; `now` in unix seconds. */
export function saveTriagePosition(db: Database, queryKey: string, postId: number, now = Math.floor(Date.now() / 1000)): void {
  if (db.prepare('SELECT 1 FROM posts WHERE id = ?').get(postId) === undefined) throw new NotFoundError(`Post ${postId} not found`);
  db.prepare(
    `INSERT INTO triage_positions (query_key, post_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (query_key) DO UPDATE SET post_id = excluded.post_id, updated_at = excluded.updated_at`,
  ).run(queryKey, postId, now);
}

/**
 * Where triage of the list `q` goes on from, or null when nothing is saved for it, or when that is its first post
 * (starting from the top is the same). The saved post, when the list still holds it. Otherwise (it was watched since,
 * say, and left Unwatched) the first post after it, in the list's own order, that the list still holds: found by
 * walking the same filter over every view from the saved post on. Null when no post after it is left. A grouped list is
 * walked in its group order, its dates read as `options` says (as `GET /api/posts/ids` reads them).
 */
export function getTriageResume(
  db: Database,
  q: LibraryQuery,
  options: GroupOptions = { timeZone: 'UTC', now: Date.now() },
): TriageResume | null {
  const saved = db.prepare('SELECT post_id, updated_at FROM triage_positions WHERE query_key = ?').get(normalizedQueryKey(q)) as
    | { post_id: number; updated_at: number }
    | undefined;
  if (saved === undefined) return null;
  const ids = selectListIds(db, q, options).ids;
  let index = ids.indexOf(saved.post_id);
  if (index < 0) {
    // Grouped by watched, a post that was watched moves to the other group of view 'all'; the plain order keeps it in
    // place, and inside each of those views it is that group's order anyway. The Trash is walked too: a post put in the
    // Trash since keeps its place, so triage goes on from the post after it.
    const all = selectListIds(db, { ...q, view: 'all', group: q.group === 'watched' ? 'none' : q.group }, options, true).ids;
    const from = all.indexOf(saved.post_id);
    if (from < 0) return null;
    const place = new Map(ids.map((id, i) => [id, i]));
    for (let i = from + 1; i < all.length && index < 0; i++) index = place.get(all[i]) ?? -1;
  }
  if (index <= 0) return null;
  return { postId: ids[index], index, updatedAt: saved.updated_at };
}
