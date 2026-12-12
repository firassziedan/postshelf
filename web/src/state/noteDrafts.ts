import { api, ApiError } from '../api/client.ts';
import { postLink } from '../lib/libraryLink.ts';
import { notesDeletedByLock } from '../lib/lockCopy.ts';

/** What the drafts store needs from `localStorage`. */
type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export type NoteDraft = { text: string; at: number };

const PREFIX = 'noteDraft:';
/** Where the count of the drafts the lock deleted waits to be said (see `deletedByLock`). */
const DELETED_KEY = 'igd.notesDeletedByLock';

const toDraft = (raw: string | null): NoteDraft | undefined => {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && 'text' in value && 'at' in value)
      if (typeof value.text === 'string' && typeof value.at === 'number') return { text: value.text, at: value.at };
  } catch {
    // Not ours, or damaged: not a draft.
  }
  return undefined;
};

/** The count `storage` keeps of the drafts the lock deleted; 0 when there is none, or it is damaged. */
const deletedIn = (s: KeyValueStorage): number => {
  const count = Number(s.getItem(DELETED_KEY));
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
};

/**
 * Notes whose save failed, kept in the browser so closing the popup or the page does not lose them: one
 * entry per post, `noteDraft:<postId>`. `storage` is asked for on every use, and every use is guarded: a
 * browser with storage blocked (some private windows) or full simply keeps nothing, and everything else
 * carries on (the note field keeps the text in memory for as long as the page lives).
 */
export function createNoteDrafts(storage: () => KeyValueStorage, now: () => number = Date.now) {
  const guarded = <T>(fallback: T, run: (s: KeyValueStorage) => T): T => {
    try {
      return run(storage());
    } catch {
      return fallback;
    }
  };

  const list = (): (NoteDraft & { postId: number })[] =>
    guarded([], (s) => {
      const found: (NoteDraft & { postId: number })[] = [];
      for (let i = 0; i < s.length; i++) {
        const key = s.key(i);
        if (key === null || !key.startsWith(PREFIX)) continue;
        const postId = Number(key.slice(PREFIX.length));
        const draft = toDraft(s.getItem(key));
        if (Number.isSafeInteger(postId) && postId > 0 && draft) found.push({ postId, ...draft });
      }
      return found.sort((a, b) => a.postId - b.postId);
    });

  return {
    get: (postId: number): NoteDraft | undefined => guarded(undefined, (s) => toDraft(s.getItem(PREFIX + postId))),
    set: (postId: number, text: string): void =>
      guarded(undefined, (s) => s.setItem(PREFIX + postId, JSON.stringify({ text, at: now() } satisfies NoteDraft))),
    remove: (postId: number): void => guarded(undefined, (s) => s.removeItem(PREFIX + postId)),
    /**
     * Removes every draft, damaged ones too, which may still hold text (the lock went on: noteSessions.ts). Returns how
     * many it removed.
     */
    clear: (): number =>
      guarded(0, (s) => {
        const keys: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const key = s.key(i);
          if (key !== null && key.startsWith(PREFIX)) keys.push(key);
        }
        for (const key of keys) s.removeItem(key);
        return keys.length;
      }),
    list,
    count: (): number => list().length,
    /**
     * How many drafts the lock deleted that this browser has not been told of yet (A14b): the number alone, no text and
     * no post. `add` counts more, `take` reads it and removes it, `drop` removes it unread.
     */
    deletedByLock: {
      add: (count: number): void => guarded(undefined, (s) => s.setItem(DELETED_KEY, String(deletedIn(s) + count))),
      take: (): number =>
        guarded(0, (s) => {
          const count = deletedIn(s);
          s.removeItem(DELETED_KEY);
          return count;
        }),
      drop: (): void => guarded(undefined, (s) => s.removeItem(DELETED_KEY)),
    },
  };
}

export type NoteDrafts = ReturnType<typeof createNoteDrafts>;

/** The app's drafts, in the browser's `localStorage`. */
export const noteDrafts: NoteDrafts = createNoteDrafts(() => window.localStorage);

export const unsavedNotesMessage = (count: number): string =>
  `${count} ${count === 1 ? 'note' : 'notes'} couldn't be saved. Open the post to retry.`;

/** What the start-up check needs to know about a post that has a draft (a `PostDetail` has it all). */
export type DraftPost = { id: number; shortcode: string; ownerUsername: string | null; note: string };

/** How many posts a message names before it says "and N more". */
const NAMED = 3;

/** The posts whose notes are waiting, by their account (or shortcode, for a post without one). */
function unsavedNotesNamed(posts: readonly DraftPost[]): string {
  const names = posts.map((p) => (p.ownerUsername ? `@${p.ownerUsername}` : p.shortcode));
  const listed =
    names.length <= NAMED
      ? names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
      : `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more`;
  const many = posts.length > 1;
  return `${posts.length} ${many ? 'notes' : 'note'} couldn't be saved: ${listed}. Open the ${many ? 'posts' : 'post'} to retry.`;
}

/** A post as the start-up check needs it; null when there is no such post. Throws when the server cannot be asked. */
export async function loadPostForDraft(postId: number): Promise<DraftPost | null> {
  try {
    return await api.get<DraftPost>(`/api/posts/${postId}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/**
 * At start-up, the notes kept from an earlier visit are checked with the server before anything is said. A
 * draft is dropped when the server has that very note (the save sent as the page closed got through after
 * all) or when its post is gone; one toast names the posts whose notes are still waiting, with a link that
 * opens the first. When the server cannot be asked, every draft is kept and counted as before.
 */
export async function announceUnsavedNotes(
  drafts: Pick<NoteDrafts, 'list' | 'get' | 'remove'>,
  toasts: { info: (message: string, action?: { label: string; to: string }) => unknown },
  load: (postId: number) => Promise<DraftPost | null>,
): Promise<void> {
  const checked = await Promise.all(
    drafts.list().map(async (draft) => {
      try {
        return { draft, post: await load(draft.postId) };
      } catch {
        return { draft, post: undefined };
      }
    }),
  );
  if (checked.some(({ post }) => post === undefined)) {
    toasts.info(unsavedNotesMessage(checked.length));
    return;
  }
  const waiting: DraftPost[] = [];
  for (const { draft, post } of checked) {
    // A draft written again while this ran is being worked on: leave it, and leave it unannounced.
    if (drafts.get(draft.postId)?.text !== draft.text) continue;
    if (post && post.note !== draft.text) waiting.push(post);
    else drafts.remove(draft.postId);
  }
  if (waiting.length > 0)
    toasts.info(unsavedNotesNamed(waiting), { label: 'Open', to: postLink(waiting[0], '').pathname });
}

/**
 * As the app opens, says how many unsaved notes the lock deleted in this browser since it last said so, once, and
 * forgets the count (A14b). Nothing when none were, or the storage is blocked. A notice, not a confirmation: nothing
 * the person did went well.
 */
export function announceNotesDeletedByLock(
  drafts: Pick<NoteDrafts, 'deletedByLock'>,
  toasts: { notice: (message: string) => unknown },
): void {
  const count = drafts.deletedByLock.take();
  if (count > 0) toasts.notice(notesDeletedByLock(count));
}
