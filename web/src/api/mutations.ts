import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { BulkAction, BulkSelector, Folder, ImportResult, Label, PostDetail } from '../../../shared/types.ts';
import { api } from './client.ts';
import { LIST_KEYS, queryKeys } from './keys.ts';
import { optimistic, patchCached } from './optimistic.ts';
import type { Edit, FieldEdit } from './optimistic.ts';
import { uploadImportFiles } from './uploadImport.ts';
import type { UploadProgress } from './uploadImport.ts';

// ---------------------------------------------------------------------------------------------------
// Editing one post (see optimistic.ts)
// ---------------------------------------------------------------------------------------------------

const withId = (ids: number[], id: number, on: boolean): number[] =>
  on ? (ids.includes(id) ? ids : [...ids, id].sort((a, b) => a - b)) : ids.filter((x) => x !== id);

type UpdatePostVars = { postId: number; watched?: boolean; note?: string };

/** The counts hold the watched flag but no note count: an edit that only sets the note leaves them as they are. */
const changesCountsOfWatched = ({ watched }: UpdatePostVars): boolean => watched !== undefined;

/** Marks a post watched/unwatched and/or replaces its note. */
export function useUpdatePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, ...body }: UpdatePostVars) => api.patch<PostDetail>(`/api/posts/${postId}`, body),
    ...optimistic<UpdatePostVars>(qc, ({ watched, note }, { card, detail }) => {
      const before = card ?? detail;
      const fields: FieldEdit[] = [];
      if (before && watched !== undefined) {
        const was = before.watched;
        fields.push({ field: 'watched', restore: { change: () => ({ watched: was }) } });
      }
      if (before && note !== undefined) {
        const hadNote = before.hasNote;
        const oldNote = detail?.note;
        fields.push({
          field: 'note',
          restore: { change: () => ({ hasNote: hadNote }), detailOnly: oldNote !== undefined ? { note: oldNote } : {} },
        });
      }
      return {
        apply: {
          change: () => ({
            ...(watched !== undefined && { watched }),
            ...(note !== undefined && { hasNote: note !== '' }),
          }),
          detailOnly: note !== undefined ? { note } : {},
        },
        fields,
      };
    }, changesCountsOfWatched),
    // The server stamps the watched time; the flags and the note are already what was sent.
    onSuccess: (post) => patchCached(qc, post.id, () => ({}), { watchedAt: post.watchedAt }),
  });
}

type LabelVars = { postId: number; labelId: number; on: boolean };
type FolderVars = { postId: number; folderId: number; on: boolean };

/** Adds (`on: true`) or removes a label on one post. */
export function useSetPostLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, labelId, on }: LabelVars) => {
      const path = `/api/posts/${postId}/labels/${labelId}`;
      return on ? api.put<void>(path) : api.del<void>(path);
    },
    ...optimistic<LabelVars>(qc, ({ labelId, on }, { card, detail }) => {
      const before = card ?? detail;
      const set = (value: boolean): Edit => ({ change: (post) => ({ labelIds: withId(post.labelIds, labelId, value) }) });
      // The way back is whether the post had the label, not the opposite of the request: adding a label it
      // already had must not take it off when the request fails.
      const fields = before ? [{ field: `label/${labelId}`, restore: set(before.labelIds.includes(labelId)) }] : [];
      return { apply: set(on), fields };
    }),
  });
}

/** Adds (`on: true`) or removes one post from a folder. */
export function useSetPostFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, folderId, on }: FolderVars) => {
      const path = `/api/posts/${postId}/folders/${folderId}`;
      return on ? api.put<void>(path) : api.del<void>(path);
    },
    ...optimistic<FolderVars>(qc, ({ folderId, on }, { card, detail }) => {
      const before = card ?? detail;
      const set = (value: boolean): Edit => ({
        change: (post) => ({ folderIds: withId(post.folderIds, folderId, value) }),
      });
      const fields = before ? [{ field: `folder/${folderId}`, restore: set(before.folderIds.includes(folderId)) }] : [];
      return { apply: set(on), fields };
    }),
  });
}

// ---------------------------------------------------------------------------------------------------
// Changes that reshape what lists contain: lists are refetched, from a new snapshot
// ---------------------------------------------------------------------------------------------------

/** Invalidates the key families in the order given (for a list, LIST_KEYS: the snapshot before its windows). */
const invalidate = (qc: QueryClient, ...keys: (readonly string[])[]) =>
  Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));

/**
 * For the label and folder mutations and the import page's: their forms, the delete confirmation and the page
 * show a failure themselves, as an alert beside what the user was doing, so the query client's error toast
 * (see queryClient.ts) stays quiet for them.
 */
const SHOWN_BY_FORM = { silent: true };

/**
 * Runs a bulk action. Build `selector` with `toSelector(selection, query)` when the user acts; a query
 * selector must be the whole `LibraryQuery`, never a part of it (a missing filter would widen the action).
 */
export function useBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (request: { selector: BulkSelector; action: BulkAction }) =>
      api.post<{ affected: number }>('/api/bulk', request),
    onSuccess: () => invalidate(qc, ...LIST_KEYS, queryKeys.post, queryKeys.counts),
  });
}

export function useCreateLabel() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: (body: { name: string; color: string }) => api.post<Label>('/api/labels', body),
    onSuccess: () => invalidate(qc, queryKeys.labels, queryKeys.counts),
  });
}

export function useUpdateLabel() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: ({ id, ...body }: { id: number; name?: string; color?: string }) =>
      api.patch<Label>(`/api/labels/${id}`, body),
    onSuccess: () => invalidate(qc, queryKeys.labels),
  });
}

/** Deleting a label takes it off every post, so lists are refetched too. */
export function useDeleteLabel() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: (id: number) => api.del<void>(`/api/labels/${id}`),
    onSuccess: () => invalidate(qc, queryKeys.labels, ...LIST_KEYS, queryKeys.post, queryKeys.counts),
  });
}

export function useCreateFolder() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: (body: { name: string; emoji?: string | null }) => api.post<Folder>('/api/folders', body),
    onSuccess: () => invalidate(qc, queryKeys.folders, queryKeys.counts),
  });
}

export function useUpdateFolder() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: ({ id, ...body }: { id: number; name?: string; emoji?: string | null; position?: number }) =>
      api.patch<Folder>(`/api/folders/${id}`, body),
    onSuccess: () => invalidate(qc, queryKeys.folders),
  });
}

/** Deleting a folder takes it off every post, so lists are refetched too. */
export function useDeleteFolder() {
  const qc = useQueryClient();
  return useMutation({
    meta: SHOWN_BY_FORM,
    mutationFn: (id: number) => api.del<void>(`/api/folders/${id}`),
    onSuccess: () => invalidate(qc, queryKeys.folders, ...LIST_KEYS, queryKeys.post, queryKeys.counts),
  });
}

// ---------------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------------

export type UploadImportVars = {
  /** The export's `.json` files (a ZIP is unpacked by the page first; see lib/zipExtract.ts). */
  files: File[];
  onProgress?: (progress: UploadProgress) => void;
  /** Aborting it cancels the upload; the mutation then fails with an `AbortError`. */
  signal?: AbortSignal;
};

/** Uploads export files and returns the preview of what committing them would do. The page shows a failure. */
export function useUploadImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ files, onProgress, signal }: UploadImportVars) => uploadImportFiles(files, { onProgress, signal }),
    onSuccess: () => invalidate(qc, queryKeys.imports),
    meta: SHOWN_BY_FORM,
  });
}

/** Commits a staged import. The server does it in one go, so a first import of a big library takes a while. */
export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (importId: number) => api.post<ImportResult>(`/api/imports/${importId}/commit`),
    // The library changed wholesale. (Every query is marked out of date before any is refetched, so a list
    // window refetched here also waits for its new snapshot.)
    onSuccess: () => qc.invalidateQueries(),
    meta: SHOWN_BY_FORM,
  });
}

export function useDiscardImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (importId: number) => api.post<{ ok: true }>(`/api/imports/${importId}/discard`),
    onSuccess: () => invalidate(qc, queryKeys.imports),
    meta: SHOWN_BY_FORM,
  });
}
