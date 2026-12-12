import type { Database } from 'node:sqlite';
import { PROFILE_MIN_POSTS } from '../../../shared/types.ts';
import type { ProfileDetail, ProfileList, ProfileSummary } from '../../../shared/types.ts';

// Profiles: the accounts the user saved at least PROFILE_MIN_POSTS posts from (not counting the Trash). A profile is not stored; it is the posts
// of one owner_username, counted through the posts_owner index (a covering index: no table row is read to count).

// The display name is the one on the account's newest post that has one (a name can change; the last one added says
// it as it is now). Asked per account, after the counting, so only the posts of the accounts that qualify are read.
const nameOf = (username: string) =>
  `(SELECT p.owner_name FROM posts p WHERE p.owner_username = ${username} AND p.owner_name <> '' ORDER BY p.id DESC LIMIT 1)`;

// Posts in the Trash are not counted. They are subtracted rather than filtered out: counting them apart reads only the
// few trashed posts (posts_trashed), and the count of all of them stays index-only.
const GROUPED = `SELECT g.username AS username, g.n - coalesce(t.n, 0) AS n
  FROM (SELECT owner_username AS username, count(*) AS n FROM posts
        WHERE owner_username IS NOT NULL AND owner_username <> '' GROUP BY owner_username) g
  LEFT JOIN (SELECT owner_username AS username, count(*) AS n FROM posts
             WHERE trashed_at IS NOT NULL GROUP BY owner_username) t ON t.username = g.username
  WHERE g.n - coalesce(t.n, 0) >= ?`;

/**
 * Every profile, most saved first (ties A–Z), and how many there are. `limit` keeps the first that many; the sidebar
 * shows a few, the Profiles page asks for all of them.
 */
export function listProfiles(db: Database, opts: { limit?: number } = {}): ProfileList {
  const limit = opts.limit ?? -1; // SQLite reads a negative LIMIT as none
  const { total } = db.prepare(`SELECT count(*) AS total FROM (${GROUPED})`).get(PROFILE_MIN_POSTS) as { total: number };
  // Ordered and cut in the inner query, so the names are read only for the profiles returned (10 for the sidebar).
  const rows = db
    .prepare(
      `SELECT g.username AS username, g.n AS count, ${nameOf('g.username')} AS name
       FROM (SELECT * FROM (${GROUPED}) ORDER BY n DESC, username LIMIT ?) g ORDER BY g.n DESC, g.username`,
    )
    .all(PROFILE_MIN_POSTS, limit) as { username: string; count: number; name: string | null }[];
  const profiles: ProfileSummary[] = rows.map(({ username, count, name }) => ({ username, name, count }));
  return { total, profiles };
}

/**
 * One account's saved posts in numbers, whatever their count (a profile opened by its link shows even when the account
 * has fallen under the minimum); null when no post of it is saved.
 */
export function getProfile(db: Database, username: string): ProfileDetail | null {
  const row = db
    .prepare(
      `SELECT count(*) AS count, count(watched_at) AS watched, ${nameOf('?1')} AS name
       FROM posts WHERE owner_username = ?1 AND trashed_at IS NULL`,
    )
    .get(username) as { count: number; watched: number; name: string | null };
  if (row.count === 0) return null;
  return { username, name: row.name, count: row.count, watched: row.watched };
}

/** How many posts of `username` are saved; 0 for no account. One index range, for the post viewer's profile button. */
export function ownerPostCount(db: Database, username: string | null): number {
  if (username === null || username === '') return 0;
  const { n } = db
    .prepare(
      `SELECT (SELECT count(*) FROM posts WHERE owner_username = ?1)
            - (SELECT count(*) FROM posts WHERE trashed_at IS NOT NULL AND owner_username = ?1) AS n`,
    )
    .get(username) as { n: number };
  return n;
}
