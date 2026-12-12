import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { IgRequestEntry, InstagramStatus, ProbeReport, SyncStatus } from '../../../shared/instagram.ts';
import type { PostDetail } from '../../../shared/types.ts';
import { secureContext } from '../lib/secureContext.ts';
import { api } from './client.ts';
import { patchCached } from './optimistic.ts';

// Instagram, for the banner, Settings and the post popup: the bridge and pacer status, the pairing code, the Pause
// switch, the request log, the probe, the saved-posts sync, and asking Instagram about one post. The statuses are kept
// current by the server's `instagram` and `sync` events (see useServerEvents).

export const instagramKeys = {
  status: ['instagram', 'status'],
  sync: ['instagram', 'sync'],
  pairing: ['instagram', 'pairing'],
  requests: ['instagram', 'requests'],
  downloads: ['downloads'],
} as const;

const REQUESTS_SHOWN = 50;
const REQUESTS_REFRESH_MS = 10_000;

/** The status, fetched once and then replaced by every `instagram` event: it is never stale on its own. */
export const instagramStatusOptions = () =>
  queryOptions({
    queryKey: instagramKeys.status,
    queryFn: ({ signal }) => api.get<InstagramStatus>('/api/instagram/status', signal),
    staleTime: Infinity,
  });

/**
 * The status. `refetchEveryMs` also reads it again on a timer, for a page that shows what changes with time alone
 * (a lane closing, a budget window ending), which sends no event.
 */
export const useInstagramStatus = (refetchEveryMs?: number) =>
  useQuery({ ...instagramStatusOptions(), refetchInterval: refetchEveryMs ?? false });

/**
 * The pairing code. It is a secret, so it is dropped from the cache as soon as nothing shows it. A page on plain http
 * (a phone over Wi-Fi) never asks for it: the server gives it only to this computer (L5), so the request could only be
 * refused (L6).
 */
export const pairingCodeOptions = () =>
  queryOptions({
    queryKey: instagramKeys.pairing,
    queryFn: ({ signal }) => api.get<{ code: string }>('/api/instagram/pairing', signal),
    staleTime: Infinity,
    gcTime: 0,
    enabled: secureContext(),
  });

export const usePairingCode = () => useQuery(pairingCodeOptions());

/** Makes a new pairing code; the extension is disconnected until it gets the new one. */
export function useRegeneratePairing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ code: string }>('/api/instagram/pairing/regenerate'),
    onSuccess: (data) => qc.setQueryData(instagramKeys.pairing, data),
  });
}

/** The Pause switch, off: every Instagram request stops until Resume. */
export function usePauseInstagram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InstagramStatus>('/api/instagram/pause'),
    onSuccess: (status) => qc.setQueryData(instagramKeys.status, status),
  });
}

/** Resume: clears any pause (the user's, a hard stop, or three 429s). */
export function useResumeInstagram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InstagramStatus>('/api/instagram/resume'),
    onSuccess: (status) => qc.setQueryData(instagramKeys.status, status),
  });
}

/** The sync's status, fetched once and then replaced by every `sync` event (the stream sends one when it connects). */
export const syncStatusOptions = () =>
  queryOptions({
    queryKey: instagramKeys.sync,
    queryFn: ({ signal }) => api.get<SyncStatus>('/api/instagram/sync', signal),
    staleTime: Infinity,
  });

export type SyncAction = 'start' | 'stop' | 'now';

/** Start, Stop and Sync now. Each answers with the sync's new status, which replaces the cached one. */
export function useSyncAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: SyncAction) => api.post<SyncStatus>('/api/instagram/sync', { action }),
    onSuccess: (status) => qc.setQueryData(instagramKeys.sync, status),
  });
}

/** The newest requests sent to Instagram, read again every 10 s while shown. */
export const useInstagramRequests = () =>
  useQuery({
    queryKey: instagramKeys.requests,
    queryFn: ({ signal }) => api.get<IgRequestEntry[]>(`/api/instagram/requests?limit=${REQUESTS_SHOWN}`, signal),
    refetchInterval: REQUESTS_REFRESH_MS,
  });

/**
 * Test connection: a probe of one saved-feed page, as background work. Its result and its error are shown next to the
 * button (`silent`: no toast as well). The request log is read again once it is done.
 */
export function useProbe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ProbeReport>('/api/instagram/probe', { feedPages: 1, mediaInfo: [] }),
    meta: { silent: true },
    onSettled: () => qc.invalidateQueries({ queryKey: instagramKeys.requests }),
  });
}

/**
 * Asks Instagram about one post through the interactive lane, as its popup shows it: its media, privacy and thumbnail.
 * The activity ping goes first and is waited for, so the lane is open by the time the request arrives. `signal` gives
 * both up (the popup moved on; see createEnrichRunner), and the server then drops the queued Instagram request. The
 * answer patches only what Instagram filled in (the thumbnail, the badges, and an owner or caption the export left
 * empty) into the cached card and detail, so an edit the user makes meanwhile is never undone. It is a plain request,
 * not a mutation: a refusal (409: the bridge is away, Instagram is paused, the budget is used up), a failure or the
 * abort rejects to the caller and never raises the app's error toast. The embed keeps playing.
 */
export function useEnrichPost(): (postId: number, signal: AbortSignal) => Promise<void> {
  const qc = useQueryClient();
  return useCallback(
    async (postId: number, signal: AbortSignal) => {
      await api.post('/api/instagram/activity', undefined, { signal }).catch(() => {});
      const post = await api.post<PostDetail>(`/api/posts/${postId}/enrich`, undefined, { signal });
      patchCached(
        qc,
        post.id,
        () => ({
          thumbVersion: post.thumbVersion,
          igStatus: post.igStatus,
          isPrivate: post.isPrivate,
          mediaType: post.mediaType,
          ownerUsername: post.ownerUsername,
          captionPreview: post.captionPreview,
        }),
        {
          caption: post.caption,
          ownerName: post.ownerName,
          ownerUrl: post.ownerUrl,
          takenAt: post.takenAt,
          durationS: post.durationS,
          carouselCount: post.carouselCount,
        },
      );
    },
    [qc],
  );
}
