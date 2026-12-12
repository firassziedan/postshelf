import type { FileEntry } from '@zip.js/zip.js';
import { MAX_UPLOAD_BYTES } from '../../../shared/limits.ts';

/** Where Instagram puts the saved posts in an export: `saved_posts.json`, or numbered parts of it. */
const SAVED_POSTS = /(^|\/)saved_posts(_\d+)?\.json$/;

const NOT_READABLE = 'This file is not a readable ZIP archive. It may be damaged or incomplete.';

const slashed = (path: string) => path.replaceAll('\\', '/');
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** `saved_posts.json` is part 0, `saved_posts_3.json` part 3: the order they are meant to be read in. */
const partNumber = (path: string) => Number(/_(\d+)\.json$/.exec(path)?.[1] ?? 0);

/**
 * The saved-posts files inside an Instagram export ZIP, as `File`s named by their base name. Only those
 * entries are read: a multi-gigabyte export is opened by its table of contents, so the photos and videos
 * in it are never loaded, let alone uploaded. Throws when the ZIP is unreadable or holds no saved posts.
 */
export async function extractSavedPostsFiles(zip: Blob): Promise<File[]> {
  // Loaded when a ZIP is actually chosen: the library is large, and most visits never need it.
  const { BlobReader, BlobWriter, ZipReader } = await import('@zip.js/zip.js');
  // Web workers keep the unpacking off the page's thread in a browser; `node --test` has none.
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: typeof window !== 'undefined' });
  try {
    let entries;
    try {
      entries = await reader.getEntries();
    } catch {
      throw new Error(NOT_READABLE);
    }
    const wanted = entries
      .filter((entry): entry is FileEntry => !entry.directory && SAVED_POSTS.test(slashed(entry.filename)))
      .sort((a, b) => partNumber(a.filename) - partNumber(b.filename) || a.filename.localeCompare(b.filename));
    if (wanted.length === 0) throw new Error('No saved_posts.json found in this ZIP');

    // The table of contents says how big each file unpacks to: one the server would refuse is refused now,
    // before minutes of unpacking (a damaged ZIP can claim tens of gigabytes).
    for (const entry of wanted)
      if (entry.uncompressedSize > MAX_UPLOAD_BYTES)
        throw new Error(
          `${baseName(slashed(entry.filename))} inside this ZIP is larger than the 2 GB upload limit, so it cannot be imported`,
        );

    const files: File[] = [];
    for (const entry of wanted) {
      let content: Blob;
      try {
        content = await entry.getData(new BlobWriter('application/json'));
      } catch {
        throw new Error(NOT_READABLE);
      }
      files.push(new File([content], baseName(slashed(entry.filename)), { type: 'application/json' }));
    }
    return files;
  } finally {
    await reader.close();
  }
}
