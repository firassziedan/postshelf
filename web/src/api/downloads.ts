import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DownloadsStatus } from '../../../shared/instagram.ts';
import type { BulkSelector, PostDetail } from '../../../shared/types.ts';
import { api } from './client.ts';
import { instagramKeys } from './instagram.ts';
import { LIST_KEYS, queryKeys } from './keys.ts';
import { patchCached } from './optimistic.ts';

// Downloads, for the Download buttons, the bulk bar and Settings: queueing posts, the queue's status (kept current by
// the server's `downloads` events, see useServerEvents), Delete download, and the free-space guard. A post's own
// state follows the `cards` events (see cardPatches).

/** What queueing answers: how many posts went in the queue, and how many were downloaded or queued already. */
export type QueueResult = { queued: number; skipped: number };
/** The download settings: where the files go, and the free space downloads leave on the disk. */
export type DownloadSettings = { folder: string; minFreeGb: number };

/** The queue's status, fetched once and then replaced by every `downloads` event (the stream sends one on connect). */
export const downloadsStatusOptions = () =>
  queryOptions({
    queryKey: instagramKeys.downloads,
    queryFn: ({ signal }) => api.get<DownloadsStatus>('/api/downloads', signal),
    staleTime: Infinity,
  });

export const useDownloadsStatus = () => useQuery(downloadsStatusOptions());

export const useDownloadSettings = () =>
  useQuery({
    queryKey: ['downloadSettings'],
    queryFn: ({ signal }) => api.get<DownloadSettings>('/api/settings/downloads', signal),
  });

/**
 * Queues one post for download: the Download button, and the triage `D` key. It is the user asking, so the activity
 * ping goes first and its fresh links (when it needs them) come through the interactive lane. A post that was queued
 * shows `Queued…` at once; the `cards` events take it on from there. A failure raises the app's error toast.
 */
export function useDownloadPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (postId: number) => {
      await api.post('/api/instagram/activity').catch(() => {});
      return api.post<QueueResult>('/api/downloads', { selector: { ids: [postId] } });
    },
    onSuccess: (result, postId) => {
      if (result.queued > 0) patchCached(qc, postId, () => ({ downloadState: 'queued' }), { downloadError: null });
    },
  });
}

/**
 * Queues every selected post for download, as background work. Build `selector` with `toSelector(selection, query)`
 * when the user acts. The lists are read again, so their posts show what was queued.
 */
export function useQueueDownloads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (selector: BulkSelector) => api.post<QueueResult>('/api/downloads', { selector }),
    onSuccess: () => Promise.all([...LIST_KEYS, queryKeys.post].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

/** Delete download: the files go, and the post is as if it was never downloaded. Its player stops using the files. */
export function useDeleteDownload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (postId: number) => api.del<PostDetail>(`/api/posts/${postId}/download`),
    onSuccess: (post) => {
      const { downloadBytes, downloadError, downloadedAt } = post;
      patchCached(qc, post.id, () => ({ downloadState: post.downloadState }), { downloadBytes, downloadError, downloadedAt });
      void qc.invalidateQueries({ queryKey: ['playback', post.id] });
      void qc.invalidateQueries({ queryKey: queryKeys.counts });
    },
  });
}

/** Sets the free space to keep (whole GB, 1 to 500). The section shows a failure itself, so there is no toast. */
export function useSetMinFreeGb() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (minFreeGb: number) => api.put<DownloadsStatus>('/api/settings/downloads', { minFreeGb }),
    onSuccess: (status) => {
      qc.setQueryData(instagramKeys.downloads, status);
      void qc.invalidateQueries({ queryKey: ['downloadSettings'] });
    },
    meta: { silent: true },
  });
}
