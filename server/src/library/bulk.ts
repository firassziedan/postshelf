import type { Database } from 'node:sqlite';
import type { BulkAction, BulkSelector } from '../../../shared/types.ts';
import { withTransaction } from '../db/transaction.ts';
import { ValidationError } from './errors.ts';
import { selectPostIds } from './query.ts';
import { assertExists, nowSeconds } from './util.ts';

// Every statement takes the post ids as one JSON array, so thousands of posts stay under SQLite's
// bound-variable limit. Ids that are not posts match nothing. `changes` counts only the rows that
// really changed: INSERT OR IGNORE skips memberships that exist, and the UPDATEs filter on the old state.
const IDS = 'SELECT value FROM json_each(?)';

function checkedIds(value: unknown, what: string): number[] {
  if (!Array.isArray(value) || !value.every((id) => Number.isSafeInteger(id)))
    throw new ValidationError(`${what} must be a list of post ids`);
  return value as number[];
}

/** Checks the action's target exists and returns the statement that applies it to a JSON list of post ids. */
function prepareAction(db: Database, action: BulkAction, now: number): (idsJson: string) => number {
  const run = (sql: string, ...params: (string | number)[]) => (idsJson: string) =>
    Number(db.prepare(sql).run(...params, idsJson).changes);
  switch (action.type) {
    case 'watched':
      if (typeof action.value !== 'boolean') throw new ValidationError('watched must be true or false');
      // Marking watched keeps an existing watched_at, like marking a single post does.
      return action.value
        ? run(`UPDATE posts SET watched_at = ? WHERE watched_at IS NULL AND id IN (${IDS})`, now)
        : run(`UPDATE posts SET watched_at = NULL WHERE watched_at IS NOT NULL AND id IN (${IDS})`);
    case 'trash':
      if (typeof action.value !== 'boolean') throw new ValidationError('trash must be true or false');
      // Putting a post in the Trash again keeps when it first went there.
      return action.value
        ? run(`UPDATE posts SET trashed_at = ? WHERE trashed_at IS NULL AND id IN (${IDS})`, now)
        : run(`UPDATE posts SET trashed_at = NULL WHERE trashed_at IS NOT NULL AND id IN (${IDS})`);
    case 'addLabel':
      assertExists(db, 'labels', action.labelId, 'Label');
      return run(
        `INSERT OR IGNORE INTO post_labels (post_id, label_id) SELECT id, ? FROM posts WHERE id IN (${IDS})`,
        action.labelId,
      );
    case 'removeLabel':
      assertExists(db, 'labels', action.labelId, 'Label');
      return run(`DELETE FROM post_labels WHERE label_id = ? AND post_id IN (${IDS})`, action.labelId);
    case 'addToFolder':
      assertExists(db, 'folders', action.folderId, 'Folder');
      return run(
        `INSERT OR IGNORE INTO folder_posts (folder_id, post_id, added_at)
         SELECT ?, id, ? FROM posts WHERE id IN (${IDS})`,
        action.folderId,
        now,
      );
    case 'removeFromFolder':
      assertExists(db, 'folders', action.folderId, 'Folder');
      return run(`DELETE FROM folder_posts WHERE folder_id = ? AND post_id IN (${IDS})`, action.folderId);
    default:
      throw new ValidationError(`Unknown bulk action: ${String((action as { type?: unknown }).type)}`);
  }
}

/**
 * The ids a selector names: its list, checked, or the posts its query matches now minus the unticked ones, in the
 * query's order. Bad input (malformed ids, an unknown view or sort) throws a ValidationError.
 */
export function selectorIds(db: Database, selector: BulkSelector): number[] {
  if ('ids' in selector) return checkedIds(selector.ids, 'ids');
  if ('query' in selector) return selectPostIds(db, selector.query, checkedIds(selector.excludeIds, 'excludeIds'));
  throw new ValidationError('A bulk selector needs ids, or a query with excludeIds');
}

/**
 * Applies one action to many posts, atomically, and returns how many posts it actually changed.
 * A query selector is resolved inside the same transaction as the write, so "select all" acts on the
 * posts that match when the action runs. Bad input (unknown view, label or folder, malformed ids) throws
 * before anything is written.
 */
export function applyBulk(
  db: Database,
  selector: BulkSelector,
  action: BulkAction,
  now: number = nowSeconds(),
): { affected: number } {
  return withTransaction(db, () => {
    const apply = prepareAction(db, action, now);
    const ids = selectorIds(db, selector);
    return { affected: ids.length === 0 ? 0 : apply(JSON.stringify(ids)) };
  });
}
