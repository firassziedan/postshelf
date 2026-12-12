import { notifyManager } from '@tanstack/react-query';
import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query';
import type { PostCard, PostDetail } from '../../../shared/types.ts';
import { queryKeys } from './keys.ts';
import type { PostsPage } from './postsQueries.ts';

// Editing one post: the cached copies change at once, and a failed request undoes its own change.

/** A change to the cached copies of a post: `change` for its card and detail, `detailOnly` for the detail's own fields. */
export type Edit = { change: (post: PostCard) => Partial<PostCard>; detailOnly?: Partial<PostDetail> };

/**
 * Writes `data` into `query`, keeping its out-of-date mark. A write clears the mark, and a list window marked out of
 * date (see refetchListsOnQueryChange) must still be fetched again when it is next shown, edited or not.
 */
function writeKeepingMark(qc: QueryClient, query: Query, data: unknown): void {
  const outOfDate = query.state.isInvalidated;
  qc.setQueryData(query.queryKey, data);
  if (outOfDate) query.invalidate();
}

/**
 * Applies each post's edit to every cached copy of it, in one pass: its card in each loaded list window, and its
 * detail. Only the windows and details that hold one of the posts are written, each once, and every observer hears
 * of it in a single notification at the end: a `cards` event of 50 posts is one re-render of the grid, not 50, and
 * the windows it does not touch keep their data, their time and their out-of-date mark.
 */
export function patchCachedMany(qc: QueryClient, edits: ReadonlyMap<number, Edit>): void {
  if (edits.size === 0) return;
  const cache = qc.getQueryCache();
  notifyManager.batch(() => {
    for (const query of cache.findAll({ queryKey: queryKeys.postCards })) {
      const page = query.state.data as PostsPage | undefined;
      if (!page?.items.some((card) => edits.has(card.id))) continue;
      const items = page.items.map((card) => {
        const edit = edits.get(card.id);
        return edit ? ({ ...card, ...edit.change(card) } as PostCard) : card;
      });
      writeKeepingMark(qc, query, { ...page, items } satisfies PostsPage);
    }
    for (const query of cache.findAll({ queryKey: queryKeys.post })) {
      const post = query.state.data as PostDetail | undefined;
      const edit = post && edits.get(post.id);
      if (!post || !edit) continue;
      writeKeepingMark(qc, query, { ...post, ...edit.change(post), ...edit.detailOnly } satisfies PostDetail);
    }
  });
}

/**
 * Applies `change` to every cached copy of post `id`: its card in each loaded list window, and its detail.
 * `detailOnly` holds fields that exist only on the detail. See {@link patchCachedMany}, which does the work.
 */
export function patchCached(
  qc: QueryClient,
  id: number,
  change: (post: PostCard) => Partial<PostCard>,
  detailOnly: Partial<PostDetail> = {},
): void {
  patchCachedMany(qc, new Map([[id, { change, detailOnly }]]));
}

/** One cached card and the cached detail of post `id`, as they are now (either can be missing). */
function cachedCopies(qc: QueryClient, id: number): { card?: PostCard; detail?: PostDetail } {
  let card: PostCard | undefined;
  for (const [, page] of qc.getQueriesData<PostsPage>({ queryKey: queryKeys.postCards })) {
    card = page?.items.find((c) => c.id === id);
    if (card) break;
  }
  const detail = qc
    .getQueriesData<PostDetail>({ queryKey: queryKeys.post })
    .map(([, d]) => d)
    .find((d) => d?.id === id);
  return { card, detail };
}

/**
 * Cancels the fetches that are on their way and would land with post `postId` as it was before the edit:
 * those of the list windows, and of the details of this post (found by the id in what they hold so far, or
 * by their key, which is the post's id or its shortcode). Details of other posts keep running: they are
 * prefetches of the posts next to the one shown (see usePostNeighbors), which say nothing about this one.
 * Returns the cancelled fetches so they can be made again afterwards.
 */
async function cancelFetchesInFlight(qc: QueryClient, postId: number): Promise<Query[]> {
  const { card, detail } = cachedCopies(qc, postId);
  const ownKeys = new Set([String(postId), card?.shortcode, detail?.shortcode]);
  const ownDetail = (query: Query) => {
    const held = query.state.data as PostDetail | undefined;
    return held?.id === postId || ownKeys.has(String(query.queryKey[1]));
  };
  const filters: QueryFilters[] = [{ queryKey: queryKeys.postCards }, { queryKey: queryKeys.post, predicate: ownDetail }];
  const running = filters.flatMap((f) => qc.getQueryCache().findAll({ ...f, fetchStatus: 'fetching' }));
  await Promise.all(filters.map((f) => qc.cancelQueries(f)));
  return running;
}

/** One field of a post that an edit sets (`watched`, `note`, `label/3`), and the edit that puts it back as it was. */
export type FieldEdit = { field: string; restore: Edit };

/** An edit of a field that the server has not answered yet. */
type Pending = { restore: Edit };

/** Per client, the unanswered edits of each field of each post (`"12/watched"`), oldest first. */
const pendingEdits = new WeakMap<QueryClient, Map<string, Pending[]>>();

function pendingFor(qc: QueryClient): Map<string, Pending[]> {
  let all = pendingEdits.get(qc);
  if (!all) pendingEdits.set(qc, (all = new Map()));
  return all;
}

const fieldKey = (postId: number, field: string) => `${postId}/${field}`;

function setPending(all: Map<string, Pending[]>, key: string, stack: Pending[]): void {
  if (stack.length > 0) all.set(key, stack);
  else all.delete(key);
}

function track(qc: QueryClient, postId: number, { field, restore }: FieldEdit): Pending {
  const all = pendingFor(qc);
  const key = fieldKey(postId, field);
  const entry: Pending = { restore };
  setPending(all, key, [...(all.get(key) ?? []), entry]);
  return entry;
}

/** The edit succeeded: it and the older edits of the field are done with, whatever becomes of their requests. */
function confirm(qc: QueryClient, postId: number, field: string, entry: Pending): void {
  const all = pendingFor(qc);
  const key = fieldKey(postId, field);
  const stack = all.get(key) ?? [];
  const at = stack.indexOf(entry);
  if (at >= 0) setPending(all, key, stack.slice(at + 1));
}

/**
 * The edit failed. Returns the edit that puts the field back, or nothing when the field is no longer this
 * edit's to put back: a later edit owns it (then it also inherits the way back, so that if it fails too
 * the field returns to how it was before both), or a later edit has already succeeded.
 */
function reject(qc: QueryClient, postId: number, field: string, entry: Pending): Edit | undefined {
  const all = pendingFor(qc);
  const key = fieldKey(postId, field);
  const stack = all.get(key) ?? [];
  const at = stack.indexOf(entry);
  if (at < 0) return undefined;
  setPending(all, key, stack.filter((e) => e !== entry));
  const later = stack[at + 1];
  if (!later) return entry.restore;
  later.restore = entry.restore;
  return undefined;
}

/**
 * Optimistic-update plumbing shared by the per-post mutations. `plan` says how to show the edit (`apply`) and
 * which fields it sets, each with the edit that restores it (built from the post as cached when the edit
 * starts, so it includes earlier edits still in flight). A failed request undoes only the fields it set and
 * still owns, so edits that overlap with it, on this post or others, keep their changes.
 */
export function optimistic<V extends { postId: number }>(
  qc: QueryClient,
  plan: (vars: V, cached: ReturnType<typeof cachedCopies>) => { apply: Edit; fields: FieldEdit[] },
  // Whether the edit can change what the sidebar counts. Most can; a note is not counted.
  changesCounts: (vars: V) => boolean = () => true,
) {
  type Context = { pending: [string, Pending][]; cancelled: Query[] };
  return {
    onMutate: async (vars: V): Promise<Context> => {
      const cancelled = await cancelFetchesInFlight(qc, vars.postId);
      const { apply, fields } = plan(vars, cachedCopies(qc, vars.postId));
      patchCached(qc, vars.postId, apply.change, apply.detailOnly);
      return { pending: fields.map((f) => [f.field, track(qc, vars.postId, f)]), cancelled };
    },
    onSettled: (_data: unknown, error: Error | null, vars: V, context: Context | undefined) => {
      for (const [field, entry] of context?.pending ?? []) {
        if (!error) confirm(qc, vars.postId, field, entry);
        else {
          const undo = reject(qc, vars.postId, field, entry);
          if (undo) patchCached(qc, vars.postId, undo.change, undo.detailOnly);
        }
      }
      // Lists are deliberately not refetched after an edit, apart from the ones cancelled above: those never
      // finished, and are fetched again now that the server has the edit. Nothing here holds up the caller.
      if (changesCounts(vars)) void qc.invalidateQueries({ queryKey: queryKeys.counts });
      const cancelled = context?.cancelled ?? [];
      if (cancelled.length > 0) void qc.invalidateQueries({ predicate: (query) => cancelled.includes(query) });
    },
  };
}
