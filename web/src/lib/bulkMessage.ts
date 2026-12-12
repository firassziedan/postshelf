/** What the toast says after a bulk action: `affected` is how many posts the action really changed. */
export const updatedMessage = (affected: number): string =>
  `Updated ${affected.toLocaleString()} ${affected === 1 ? 'post' : 'posts'}`;

const posts = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'post' : 'posts'}`;

/** What the toast says after posts were put in the Trash (`trashed`) or restored from it; `affected` as above. */
export const trashMessage = (affected: number, trashed: boolean): string =>
  trashed ? `Moved ${posts(affected)} to the Trash` : `Restored ${posts(affected)} from the Trash`;

/**
 * What the toast says after a bulk Download: how many posts were queued, and how many were skipped because they are
 * downloaded or queued already.
 */
export function downloadMessage({ queued, skipped }: { queued: number; skipped: number }): string {
  const already = skipped > 0 ? ` · ${skipped.toLocaleString()} already downloaded or queued` : '';
  if (queued === 0) return skipped > 0 ? `Nothing new to download${already}` : 'Nothing to download';
  return `Queued ${queued.toLocaleString()} ${queued === 1 ? 'post' : 'posts'} for download${already}`;
}
