import { extractSavedPostsFiles } from './zipExtract.ts';

/** The server takes at most this many files in one upload. */
export const MAX_IMPORT_FILES = 10;

const hasExtension = (file: File, extension: string) => file.name.toLowerCase().endsWith(extension);

/**
 * The files to upload for what the user chose: `.json` files as they are, and for each `.zip` just the saved
 * posts taken out of it here in the browser (the multi-gigabyte rest of an Instagram export never leaves the
 * computer). Throws an Error worded for the person if the choice cannot be imported. `onZip` is told the
 * name of each ZIP as it starts being read.
 */
export async function prepareImportFiles(chosen: File[], onZip?: (name: string) => void): Promise<File[]> {
  const unsupported = chosen.find((file) => !hasExtension(file, '.json') && !hasExtension(file, '.zip'));
  if (unsupported)
    throw new Error(
      `"${unsupported.name}" is not an export file. Choose saved_posts.json, or the ZIP that Instagram sent you.`,
    );

  const ready: File[] = [];
  for (const file of chosen) {
    if (!hasExtension(file, '.zip')) {
      ready.push(file);
      continue;
    }
    onZip?.(file.name);
    try {
      ready.push(...(await extractSavedPostsFiles(file)));
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (!message.startsWith('No saved_posts.json')) throw err;
      throw new Error(`${message}. Request the export from Instagram in JSON format, not HTML.`);
    }
  }
  if (ready.length > MAX_IMPORT_FILES)
    throw new Error(`That makes ${ready.length} files. Upload at most ${MAX_IMPORT_FILES} at a time.`);
  return ready;
}
