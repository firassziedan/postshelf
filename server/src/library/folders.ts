import type { Database } from 'node:sqlite';
import type { Folder } from '../../../shared/types.ts';
import { withTransaction } from '../db/transaction.ts';
import { NotFoundError, ValidationError } from './errors.ts';
import { assertExists, assertNameFree, cleanName, nowSeconds } from './util.ts';

const MAX_EMOJI_LENGTH = 16;

interface FolderRow {
  id: number;
  name: string;
  emoji: string | null;
  position: number;
}

const toFolder = (row: FolderRow): Folder => ({
  id: row.id,
  name: row.name,
  emoji: row.emoji,
  position: row.position,
});

/** Trimmed emoji text, or null for none (null, undefined and blank all mean "no emoji"). */
function cleanEmoji(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ValidationError('Folder emoji must be text');
  const emoji = value.trim();
  if ([...emoji].length > MAX_EMOJI_LENGTH)
    throw new ValidationError(`Folder emoji must be at most ${MAX_EMOJI_LENGTH} characters`);
  return emoji === '' ? null : emoji;
}

function cleanPosition(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new ValidationError('Folder position must be a whole number, 0 or more');
  return value;
}

/** All folders in display order (position, then creation order). */
export function listFolders(db: Database): Folder[] {
  const rows = db
    .prepare('SELECT id, name, emoji, position FROM folders ORDER BY position, id')
    .all() as unknown as FolderRow[];
  return rows.map(toFolder);
}

/** Creates a folder after all the others (position = highest + 1). */
export function createFolder(db: Database, input: { name: string; emoji?: string | null }): Folder {
  const name = cleanName(input.name, 'Folder name');
  const emoji = cleanEmoji(input.emoji);
  return withTransaction(db, () => {
    assertNameFree(db, 'folders', name);
    const { next } = db.prepare('SELECT coalesce(max(position), -1) + 1 AS next FROM folders').get() as {
      next: number;
    };
    const { lastInsertRowid } = db
      .prepare('INSERT INTO folders (name, emoji, position, created_at) VALUES (?, ?, ?, ?)')
      .run(name, emoji, next, nowSeconds());
    return { id: Number(lastInsertRowid), name, emoji, position: next };
  });
}

/** Changes the given fields only; `emoji: null` clears the emoji. */
export function updateFolder(
  db: Database,
  id: number,
  patch: Partial<{ name: string; emoji: string | null; position: number }>,
): Folder {
  const name = patch.name === undefined ? undefined : cleanName(patch.name, 'Folder name');
  const emoji = patch.emoji === undefined ? undefined : cleanEmoji(patch.emoji);
  const position = patch.position === undefined ? undefined : cleanPosition(patch.position);
  return withTransaction(db, () => {
    const current = db.prepare('SELECT id, name, emoji, position FROM folders WHERE id = ?').get(id) as
      | FolderRow
      | undefined;
    if (!current) throw new NotFoundError(`Folder ${id} not found`);
    const updated = toFolder({
      id,
      name: name ?? current.name,
      emoji: emoji === undefined ? current.emoji : emoji,
      position: position ?? current.position,
    });
    assertNameFree(db, 'folders', updated.name, id);
    db.prepare('UPDATE folders SET name = ?, emoji = ?, position = ? WHERE id = ?').run(
      updated.name,
      updated.emoji,
      updated.position,
      id,
    );
    return updated;
  });
}

/** Deletes a folder and its memberships; the posts themselves are untouched. */
export function deleteFolder(db: Database, id: number): void {
  withTransaction(db, () => {
    assertExists(db, 'folders', id, 'Folder');
    db.prepare('DELETE FROM folders WHERE id = ?').run(id);
  });
}

/** Adds the post to the folder, or removes it; doing either twice is fine (the first `added_at` stays). */
export function setPostFolder(
  db: Database,
  postId: number,
  folderId: number,
  on: boolean,
  now: number = nowSeconds(),
): void {
  withTransaction(db, () => {
    assertExists(db, 'posts', postId, 'Post');
    assertExists(db, 'folders', folderId, 'Folder');
    if (on)
      db.prepare('INSERT OR IGNORE INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, ?)').run(
        folderId,
        postId,
        now,
      );
    else db.prepare('DELETE FROM folder_posts WHERE folder_id = ? AND post_id = ?').run(folderId, postId);
  });
}
