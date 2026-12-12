import type { Database } from 'node:sqlite';
import { NotFoundError, ConflictError, ValidationError } from './errors.ts';

const MAX_NAME_LENGTH = 60;

/** Current unix time in seconds, the default timestamp of every write. */
export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** A label or folder name: trimmed, 1-60 characters (not UTF-16 units, so emoji count once). */
export function cleanName(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new ValidationError(`${what} must be text`);
  const name = value.trim();
  const length = [...name].length;
  if (length < 1 || length > MAX_NAME_LENGTH)
    throw new ValidationError(`${what} must be 1-${MAX_NAME_LENGTH} characters`);
  return name;
}

/** Throws NotFoundError unless `table` has a row with this id. */
export function assertExists(db: Database, table: 'posts' | 'labels' | 'folders', id: number, what: string): void {
  if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw new NotFoundError(`${what} ${id} not found`);
}

/** Throws ConflictError when another row of `table` already has this name (names ignore case). */
export function assertNameFree(db: Database, table: 'labels' | 'folders', name: string, exceptId: number | null = null): void {
  if (db.prepare(`SELECT 1 FROM ${table} WHERE name = ? AND id IS NOT ?`).get(name, exceptId))
    throw new ConflictError(`"${name}" already exists`);
}
