import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Deletes the files left in the uploads directory by a previous run (an upload that was cut short by a
 * crash); subdirectories are left alone. A missing directory is fine. Returns how many files were deleted.
 * Only call it when no upload can be in progress, i.e. right after this process started listening.
 */
export function clearImportsDir(dir: string): number {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  const files = entries.filter((entry) => !entry.isDirectory());
  for (const file of files) rmSync(join(dir, file.name), { force: true });
  return files.length;
}
