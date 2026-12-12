import type { QueryClient } from '@tanstack/react-query';
import { serializeLibraryQuery } from '../../../shared/query.ts';
import type { LibraryQuery, TriageResume } from '../../../shared/types.ts';
import { postIdsOptions, queryKeys } from '../api/hooks.ts';
import { createPositionSaver, POSITION_SAVE_DELAY_MS, saveTriagePosition, triageResumeOptions } from '../api/triage.ts';
import type { Step } from './usePostNeighbors.ts';

/** The list triage walks: loading while it is being taken afresh, failed, or its ids. */
export type TriageList = { status: 'loading' } | { status: 'failed'; error: unknown } | { status: 'ready'; ids: readonly number[] };

export type TriageWalkState = {
  list: TriageList;
  /** Where triage stopped before, placed in the list, to offer to go on from (see ResumePrompt); null when not asked. */
  offer: TriageResume | null;
  /** The post shown and its place in the list; null while there is none (loading, the offer, an empty list). */
  shown: { id: number; index: number } | null;
  /** The saved position could not be read: triage started from the top. */
  resumeFailed: boolean;
};

export type TriageWalkController = {
  getState(): TriageWalkState;
  subscribe(onChange: () => void): () => void;
  /** Triage opens: the list is taken afresh, and the saved position read. */
  open(): void;
  /** The list could not be loaded: take it again. */
  retry(): void;
  /** The offer's answers. */
  resume(): void;
  startFromTop(): void;
  /** Shows the post before or after the one shown; false when there is none that way. */
  step(which: Step): boolean;
  /** Shows post `postId` (a post of the upcoming strip). */
  jump(postId: number): void;
  /** Triage is left: the post shown is saved at once, and answers still on their way are ignored. */
  close(): void;
};

/**
 * Triage's walk through the list `query` describes, one post at a time. The post shown lives here only, never in the
 * URL (P16): a reload offers to go on from it instead.
 *
 * - **A fresh list (P55).** Opening takes the list as it is now: the library's cached snapshot of it may be old (posts
 *   watched since are still in an Unwatched one), while the saved position is worked out on the list as it is. Nothing
 *   shows until that fresh snapshot has arrived. It replaces the cached one, and the list's cached windows are dropped,
 *   so the upcoming strip (and the library, afterwards) slice the same list. It then keeps its posts and order while
 *   they are marked watched, like any list on screen.
 * - **Where to start.** The saved position (getTriageResume), placed in the fresh list by its id, is offered when it is
 *   past the list's first post; nothing shows, and nothing is saved, until the user answers. Otherwise triage starts at
 *   the first post.
 * - **Saving.** Each post the user goes to is saved as the place to go on from, `delayMs` after it shows (quick steps
 *   save only the last), and at once when triage is left. The first post shown at the start is saved only when it is
 *   that place already (nothing was saved, or the saved post is first now): when the position could not be read, or the
 *   saved post is not in the list, the saved place is kept until the user moves (P56).
 */
export function createTriageWalk(
  qc: QueryClient,
  query: LibraryQuery,
  { delayMs = POSITION_SAVE_DELAY_MS }: { delayMs?: number } = {},
): TriageWalkController {
  const search = serializeLibraryQuery(query).toString();
  const saver = createPositionSaver((postId) => saveTriagePosition(search, postId), delayMs);
  const listeners = new Set<() => void>();
  let state: TriageWalkState = { list: { status: 'loading' }, offer: null, shown: null, resumeFailed: false };
  let closed = false;
  // Each opening (and retry) is one generation: the answers of an earlier one are ignored.
  let generation = 0;

  const set = (next: Partial<TriageWalkState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const ids = () => (state.list.status === 'ready' ? state.list.ids : []);
  const show = (index: number, save = true) => {
    const id = ids()[index];
    set({ offer: null, shown: { id, index } });
    if (save) saver.save(id);
  };

  const load = async () => {
    const own = ++generation;
    // The cached snapshot is marked stale, so fetching it takes it again. Its windows are dropped, not just marked
    // stale: an edit keeps a window's stale mark (see patchCachedMany), so marking would do, and dropping is belt and
    // braces against a window staying a slice of the old snapshot. Nothing shows them while triage loads, and each one
    // shown later is fetched anew.
    void qc.invalidateQueries({ queryKey: postIdsOptions(query).queryKey, exact: true, refetchType: 'none' });
    qc.removeQueries({ queryKey: [...queryKeys.postCards, search] });
    const [list, saved] = await Promise.allSettled([qc.fetchQuery(postIdsOptions(query)), qc.fetchQuery(triageResumeOptions(query))]);
    if (closed || own !== generation) return;
    if (list.status === 'rejected') return set({ list: { status: 'failed', error: list.reason } });
    const all = list.value.ids;
    const resumeFailed = saved.status === 'rejected';
    const resume = saved.status === 'fulfilled' ? saved.value : null;
    const at = resume === null ? -1 : all.indexOf(resume.postId);
    const offer = resume !== null && at > 0 ? { ...resume, index: at } : null;
    set({ list: { status: 'ready', ids: all }, resumeFailed, offer, shown: null });
    if (offer === null && all.length > 0) show(0, !resumeFailed && (resume === null || at === 0));
  };

  return {
    getState: () => state,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    open() {
      closed = false;
      void load();
    },
    retry() {
      set({ list: { status: 'loading' }, offer: null, shown: null });
      void load();
    },
    resume() {
      if (state.offer) show(state.offer.index);
    },
    startFromTop() {
      if (ids().length > 0) show(0);
    },
    step(which) {
      if (state.shown === null) return false;
      const index = state.shown.index + (which === 'next' ? 1 : -1);
      if (index < 0 || index >= ids().length) return false;
      show(index);
      return true;
    },
    jump(postId) {
      const index = ids().indexOf(postId);
      if (index >= 0) show(index);
    },
    close() {
      closed = true;
      saver.flush();
    },
  };
}
