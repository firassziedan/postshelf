import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ServerEvent, SyncStatus } from '../../../shared/instagram.ts';
import type { Auth } from '../api/auth.ts';
import { useAuth } from '../api/authHooks.ts';
import { instagramKeys } from '../api/instagram.ts';
import { queryKeys } from '../api/keys.ts';
import { applyCardPatches } from '../lib/cardPatches.ts';

type Handlers = { [E in ServerEvent as E['type']]: (qc: QueryClient, data: E['data']) => void };

/**
 * A sync status replaces the one held. When the run has added posts since the last status, the sidebar's numbers and
 * the profiles are read again (an account may have reached a profile, or one grown); the lists on screen are not, so
 * the grid does not move under the user (a list catches up as its query next changes).
 */
function onSync(qc: QueryClient, data: SyncStatus): void {
  const before = qc.getQueryData<SyncStatus>(instagramKeys.sync);
  qc.setQueryData(instagramKeys.sync, data);
  if (before !== undefined && typeof data.added === 'number' && data.added > (before.added ?? 0)) {
    void qc.invalidateQueries({ queryKey: queryKeys.counts });
    void qc.invalidateQueries({ queryKey: queryKeys.profiles });
  }
}

/** What each server event does to the cache: the statuses are replaced, card patches are applied in place. */
const HANDLERS: Handlers = {
  instagram: (qc, data) => qc.setQueryData(instagramKeys.status, data),
  sync: onSync,
  downloads: (qc, data) => qc.setQueryData(instagramKeys.downloads, data),
  cards: (qc, data) => applyCardPatches(qc, data),
};
const EVENT_TYPES = Object.keys(HANDLERS);

/** The first wait before a new stream replaces one the browser gave up on; it doubles up to the cap. */
export const RECONNECT_FIRST_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;
const CLOSED = 2; // EventSource.CLOSED, which is not defined outside a browser

/** The parts of an `EventSource` the connection uses. */
export type EventSourceLike = {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: Event) => void): void;
  close(): void;
};

export type LiveEventsDeps = {
  open(url: string): EventSourceLike;
  /** One server event, its data parsed. */
  onEvent(type: string, data: unknown): void;
  /** The stream is open again after a gap: whatever was sent meanwhile was missed. */
  onReopen(): void;
  /** The browser gave up on a stream: its answer was not an event stream, such as the 401 of a locked dashboard. */
  onRefused(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
};

/**
 * Keeps one stream of `GET /api/events` open, and returns the function that closes it for good.
 *
 * The browser retries a dropped stream by itself (the stream reports an error while CONNECTING, then opens again),
 * and that is left to it. But it gives up for good when an answer is not a 200 event stream, for example the dev
 * server's proxy answering with an error while the API restarts: the stream is then CLOSED. Here that leads to a new
 * stream after `RECONNECT_FIRST_MS`, doubling up to `RECONNECT_MAX_MS` while the server stays away, and starting over
 * once a stream opens. Every open after the first, whichever way it came, calls `onReopen`. Events from a stream that
 * was replaced or closed are ignored, as is an event whose data is not JSON.
 *
 * A stream the browser gave up on calls `onRefused`, as the dashboard may have locked (its streams end with their
 * session, A13, and the browser's reconnect is then refused). A stream the browser is still retrying does not: the
 * server also ends every stream when this very browser turns the lock on, changes its password or its lock-after, and
 * the browser reconnects after a wait of its own, by when it holds the new session's cookie; a check right away could
 * race that cookie and lock the page that just made the change.
 */
export function connectServerEvents(deps: LiveEventsDeps): () => void {
  let source: EventSourceLike | null = null;
  let timer: unknown = null;
  let delay = RECONNECT_FIRST_MS;
  let openedBefore = false;
  let stopped = false;

  const start = () => {
    timer = null;
    const own = deps.open('/api/events');
    source = own;
    for (const type of EVENT_TYPES)
      own.addEventListener(type, (event) => {
        if (source !== own) return;
        let data: unknown;
        try {
          data = JSON.parse((event as MessageEvent<string>).data);
        } catch {
          return;
        }
        deps.onEvent(type, data);
      });
    own.addEventListener('open', () => {
      if (source !== own) return;
      delay = RECONNECT_FIRST_MS;
      if (openedBefore) deps.onReopen();
      openedBefore = true;
    });
    own.addEventListener('error', () => {
      // While CONNECTING the browser is retrying by itself; only a stream it gave up on is replaced.
      if (source !== own || own.readyState !== CLOSED) return;
      own.close();
      source = null;
      deps.onRefused();
      timer = deps.setTimer(start, delay);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    });
  };

  start();
  return () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    source?.close();
    source = null;
  };
}

/**
 * The cache side of the stream: each event goes to its handler, and after a gap the statuses are read again (the
 * Instagram status, sync and downloads), since events sent during the gap were lost.
 */
export function cacheHandlers(qc: QueryClient): Pick<LiveEventsDeps, 'onEvent' | 'onReopen'> {
  return {
    onEvent(type, data) {
      const handle = (HANDLERS as Record<string, ((qc: QueryClient, data: unknown) => void) | undefined>)[type];
      handle?.(qc, data);
    },
    onReopen() {
      void qc.invalidateQueries({ queryKey: ['instagram'] });
      void qc.invalidateQueries({ queryKey: instagramKeys.downloads });
    },
  };
}

/**
 * What the stream does to the page: `cacheHandlers`, and the lock's status read again when a stream is refused or opens
 * again after a gap.
 * - **Refused:** the dashboard may have locked, which then locks the page.
 * - **Opened again:** the server ends every stream as the lock is turned on or off (A13), from another browser too,
 *   and a restart (after `npm run password:reset`, say) ends them all. A page that missed the lock going off would keep
 *   its mark while its thumbnails are stored for good, and send no forget as it next sees the lock on (A12d). A stream
 *   that opened was accepted, so this read does not race the cookie of this tab's own change; A14c's hold covers one
 *   still on its way.
 */
export function streamHandlers(qc: QueryClient, auth: Pick<Auth, 'refresh'>): Omit<LiveEventsDeps, 'open' | 'setTimer' | 'clearTimer'> {
  const cache = cacheHandlers(qc);
  return {
    onEvent: cache.onEvent,
    onReopen() {
      cache.onReopen();
      void auth.refresh();
    },
    onRefused: () => void auth.refresh(),
  };
}

/** The app's one live connection to the server's events, for as long as the app is open (see `streamHandlers`). */
export function useServerEvents(): void {
  const qc = useQueryClient();
  const auth = useAuth();
  useEffect(
    () =>
      connectServerEvents({
        open: (url) => new EventSource(url),
        ...streamHandlers(qc, auth),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      }),
    [qc, auth],
  );
}
