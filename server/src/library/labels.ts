import type { Database } from 'node:sqlite';
import { LABEL_COLORS } from '../../../shared/types.ts';
import type { Label } from '../../../shared/types.ts';
import { withTransaction } from '../db/transaction.ts';
import { NotFoundError, ValidationError } from './errors.ts';
import { assertExists, assertNameFree, cleanName, nowSeconds } from './util.ts';

interface LabelRow {
  id: number;
  name: string;
  color: string;
}

const toLabel = (row: LabelRow): Label => ({ id: row.id, name: row.name, color: row.color });

function cleanColor(value: unknown): string {
  if (typeof value !== 'string' || !(LABEL_COLORS as readonly string[]).includes(value))
    throw new ValidationError(`Label color must be one of ${LABEL_COLORS.join(', ')}`);
  return value;
}

/** All labels, alphabetically (names ignore case). */
export function listLabels(db: Database): Label[] {
  const rows = db.prepare('SELECT id, name, color FROM labels ORDER BY name, id').all() as unknown as LabelRow[];
  return rows.map(toLabel);
}

export function createLabel(db: Database, input: { name: string; color: string }): Label {
  const name = cleanName(input.name, 'Label name');
  const color = cleanColor(input.color);
  return withTransaction(db, () => {
    assertNameFree(db, 'labels', name);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO labels (name, color, created_at) VALUES (?, ?, ?)')
      .run(name, color, nowSeconds());
    return { id: Number(lastInsertRowid), name, color };
  });
}

export function updateLabel(db: Database, id: number, patch: Partial<{ name: string; color: string }>): Label {
  const name = patch.name === undefined ? undefined : cleanName(patch.name, 'Label name');
  const color = patch.color === undefined ? undefined : cleanColor(patch.color);
  return withTransaction(db, () => {
    const current = db.prepare('SELECT id, name, color FROM labels WHERE id = ?').get(id) as LabelRow | undefined;
    if (!current) throw new NotFoundError(`Label ${id} not found`);
    const updated = toLabel({ id, name: name ?? current.name, color: color ?? current.color });
    assertNameFree(db, 'labels', updated.name, id);
    db.prepare('UPDATE labels SET name = ?, color = ? WHERE id = ?').run(updated.name, updated.color, id);
    return updated;
  });
}

/** Deletes a label and removes it from every post; the posts themselves are untouched. */
export function deleteLabel(db: Database, id: number): void {
  withTransaction(db, () => {
    assertExists(db, 'labels', id, 'Label');
    db.prepare('DELETE FROM labels WHERE id = ?').run(id);
  });
}

/** Adds the label to the post, or removes it; doing either twice is fine. */
export function setPostLabel(db: Database, postId: number, labelId: number, on: boolean): void {
  withTransaction(db, () => {
    assertExists(db, 'posts', postId, 'Post');
    assertExists(db, 'labels', labelId, 'Label');
    if (on) db.prepare('INSERT OR IGNORE INTO post_labels (post_id, label_id) VALUES (?, ?)').run(postId, labelId);
    else db.prepare('DELETE FROM post_labels WHERE post_id = ? AND label_id = ?').run(postId, labelId);
  });
}
