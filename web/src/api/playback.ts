import { hashKey, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { EmbedReason, Playback } from '../../../shared/instagram.ts';
import { whenVisible } from '../lib/pageVisibility.ts';
import { api } from './client.ts';

// How a post plays (GET /api/posts/:id/playback), for the player: the app's own player with the server's stream
// proxy, or Instagram's embed and the reason (see Playback).

/** How long an answer is kept when getting it again could cost an Instagram request. */
export const PLAYBACK_STALE_MS = 5 * 60_000;
/** While the lane is closed (the player says "Waiting on Instagram…"), it asks again this soon. */
const IDLE_RETRY_MS = 10_000;
/** After an ask that failed, the next waits at least IDLE_RETRY_MS, doubled for each failure in a row up to this. */
const FAILED_RETRY_MAX_MS = 60_000;

/** The least wait before the next ask after `failures` failed asks in a row (0: none, the answer's own time). */
const failedRetryMs = (failures: number): number =>
  failures === 0 ? 0 : Math.min(IDLE_RETRY_MS * 2 ** (failures - 1), FAILED_RETRY_MAX_MS);

/** The embeds Instagram was not even asked for: asking again costs no Instagram request (the pacer refuses at once). */
const NOT_ASKED: ReadonlySet<EmbedReason> = new Set(['not_connected', 'paused', 'idle', 'budget', 'rate_limited']);

/** Whether the answer is an embed shown because Instagram was not asked at all (PostShelf Bridge away, paused, a limit). */
export const wasNotAsked = (data: Playback | undefined): boolean => data?.source === 'embed' && NOT_ASKED.has(data.reason);

/**
 * How long an answer stays fresh. Kept 5 minutes when it cost Instagram a request (the links, an unavailable post, a
 * failure); an embed shown because Instagram was not asked at all is asked again whenever the post shows again, so the
 * player follows PostShelf Bridge connecting, a Resume or a new budget without the user waiting 5 minutes.
 */
export const playbackStaleTime = (data: Playback | undefined): number => (wasNotAsked(data) ? 0 : PLAYBACK_STALE_MS);

/**
 * When the player shown asks again by itself, in ms, or false: at the time an embed names (a used-up budget, a
 * slow-down), and soon while waiting on a closed lane; `nowMs` is the browser's clock. Asking once that time has come
 * is what the words under the embed promise ("trying again at …"). Such a request is unattended (see
 * scheduleUnattendedRefetch).
 */
export function playbackRefetchIn(data: Playback | undefined, nowMs: number): number | false {
  if (data?.source !== 'embed') return false;
  if (data.reason === 'idle') return IDLE_RETRY_MS;
  if ((data.reason === 'budget' || data.reason === 'rate_limited') && data.retryAt !== null)
    return Math.max(1000, data.retryAt - nowMs);
  return false;
}

export type PlaybackFetch = {
  /** Refresh the post through its saved-feed page when it needs fresh links (spec §8.3). */
  feed?: boolean;
  /**
   * Whether the user started this request (showing the post, a retry): true by default. Only then does the activity
   * ping go first. A request on a timer is not the user being there (P48), so it must not open the interactive lane:
   * it gets an answer only if the lane is open anyway.
   */
  attended?: boolean;
};

/**
 * How post `postId` plays, one cache entry per post. For a request the user started, the activity ping goes first
 * and is waited for, so the interactive lane is open by the time the server may need it. The request is tied to React
 * Query's signal: a post that is no longer shown gives its request up (and the server its share of the Instagram
 * request), so stepping quickly never holds connections. Never retried: a refusal is an answer (the embed and its
 * reason), and the next show asks again when that is free.
 */
export const playbackOptions = (postId: number, { feed = false, attended = true }: PlaybackFetch = {}) =>
  queryOptions({
    queryKey: ['playback', postId],
    queryFn: async ({ signal }) => {
      if (attended) await api.post('/api/instagram/activity', undefined, { signal }).catch(() => {});
      return api.get<Playback>(`/api/posts/${postId}/playback${feed ? '?feed=1' : ''}`, signal);
    },
    staleTime: (query) => playbackStaleTime(query.state.data),
    retry: false,
  });

/**
 * Asks again, unattended, at the time `data` names (see playbackRefetchIn), counted from `nowMs`, and no sooner than
 * `atLeastMs`: the answer lands in the cache, where the player shown picks it up. When that time comes while the page
 * is hidden, the ask waits until it shows again (P52): nobody is watching, so no Instagram request is spent on the post
 * meanwhile. Returns the way to call it off, or null when nothing is due.
 */
export function scheduleUnattendedRefetch(
  qc: QueryClient,
  postId: number,
  data: Playback | undefined,
  opts: Pick<PlaybackFetch, 'feed'>,
  nowMs: number,
  atLeastMs = 0,
): (() => void) | null {
  const due = playbackRefetchIn(data, nowMs);
  if (due === false) return null;
  const wait = Math.max(due, atLeastMs);
  let waitingForPage: (() => void) | null = null;
  const timer = setTimeout(() => {
    waitingForPage = whenVisible(() => {
      qc.fetchQuery(playbackOptions(postId, { ...opts, attended: false })).catch(() => {});
    });
  }, wait);
  return () => {
    clearTimeout(timer);
    waitingForPage?.();
  };
}

/**
 * While post `postId` is shown: asks again, unattended, at the time its answer names (see scheduleUnattendedRefetch).
 * Every fetch of the entry that settles plans the next ask from the answer kept: a new answer, the very same answer
 * again (which React Query keeps as the same data, so watching the data would miss it), or a failure (the answer
 * before it stays). So a player waiting on a closed lane checks every 10 s until the lane opens, and one waiting on a
 * budget asks at its reset. After a failure the answer kept may name a time already past, so the next ask waits at
 * least 10 s, doubling with each failure in a row up to a minute, and never polls a failing server every second.
 * Returns the way to stop, which also calls off the ask planned.
 */
export function keepAskingPlayback(qc: QueryClient, postId: number, opts: Pick<PlaybackFetch, 'feed'>): () => void {
  const { queryKey } = playbackOptions(postId, opts);
  const hash = hashKey(queryKey);
  let cancel: (() => void) | null = null;
  let failures = 0; // asks in a row that failed
  const plan = (failed: boolean) => {
    failures = failed ? failures + 1 : 0;
    cancel?.();
    const data = qc.getQueryData<Playback>(queryKey);
    cancel = scheduleUnattendedRefetch(qc, postId, data, opts, Date.now(), failedRetryMs(failures));
  };
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryHash !== hash) return;
    if (event.action.type === 'success' || event.action.type === 'error') plan(event.action.type === 'error');
  });
  plan(false);
  return () => {
    unsubscribe();
    cancel?.();
    cancel = null;
  };
}

/** How post `postId` plays, asked again by itself (unattended) at the time an embed names while it is shown. */
export function usePlayback(postId: number, opts: Pick<PlaybackFetch, 'feed'> = {}) {
  const qc = useQueryClient();
  const query = useQuery(playbackOptions(postId, opts));
  const { feed } = opts;
  useEffect(() => keepAskingPlayback(qc, postId, { feed }), [qc, postId, feed]);
  return query;
}
