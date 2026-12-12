import type { AuthStatus } from '../../../shared/auth.ts';
import type { Auth } from './auth.ts';
import { api } from './client.ts';

// A browser forgets what it stored for good while the lock was off, the first time it sees the lock on (A12d).

/** The `localStorage` key of this origin's mark: its cache holds nothing it stored while the lock was off. */
const MARK_KEY = 'igd.cacheForgotten';

type MarkStorage = () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Sets the mark in `storage`, or removes it; a storage that is blocked or full keeps none. */
function mark(storage: MarkStorage, on: boolean): void {
  try {
    if (on) storage().setItem(MARK_KEY, '1');
    else storage().removeItem(MARK_KEY);
  } catch {
    // Not marked, so the next status that says the lock is on sends the forget again.
  }
}

/**
 * This page's enable or login got through: its answer cleared this origin's cache (A12, A12a), so it is marked, before
 * the status read after it is heard. Nothing else marks it but a forget's own answer: the session cookie is shared by
 * every port of this host (A8), while the cache, the mark and `Clear-Site-Data` belong to one origin, so a status that
 * says open says nothing of this origin's cache. A session made at `localhost:5173` opens `localhost:4317` too.
 */
export function markCacheForgotten(storage: MarkStorage = () => window.localStorage): void {
  mark(storage, true);
}

/**
 * While the lock is off, thumbnails are stored for good (`immutable`), at addresses a script can guess (the library's
 * ids, A19a). The browser that turns the lock on drops them at once, and any other at its first login (A12, A12a):
 * until then, a script on its lock screen could read them from the cache with no request (A12c). So a status that says
 * the lock is on, in an origin not marked yet, sends `POST /api/auth/forget`, whose answer drops the origin's cache
 * (`Clear-Site-Data`), and marks it once it has answered with success.
 *
 * - **The mark** is kept in `storage`, the `localStorage` that every tab of this origin shares, as they share its
 *   cache. This page's own enable or login sets it too (`markCacheForgotten`). A status that says the lock is off
 *   removes it, as thumbnails are stored for good again; a forget answered after such a status marks nothing.
 * - **Any other status that says the lock is on** with no mark sends it, open or locked out: a session made at another
 *   port, say. Another tab of this origin may send one more than needed, which is harmless.
 * - **In the background:** nothing waits for it (Chrome holds such an answer about 2.5 s while it clears the cache).
 *   One that fails leaves the mark unset, and the next status that says the lock is on sends it again. This page has
 *   one on its way at a time; several tabs may send theirs at once, which is harmless. It is under `/api/auth/`, so the
 *   purge as the page locks never gives it up.
 * - **A storage that is blocked** never stops the page from locking or opening: nothing can be marked there, so every
 *   status that says the lock is on sends it.
 *
 * Only a new status counts (a status read, or the page locking): a veil or an error passes the same one on. Returns how
 * to stop.
 */
export function forgetCacheOnLock(auth: Auth, storage: MarkStorage = () => window.localStorage): () => void {
  const marked = (): boolean => {
    try {
      return storage().getItem(MARK_KEY) !== null;
    } catch {
      return false;
    }
  };
  /** The status last heard. */
  let last: AuthStatus | null = null;
  let sending = false;

  return auth.subscribe(() => {
    const before = last;
    last = auth.getSnapshot().status;
    if (last === before || last === null) return;
    if (!last.enabled) {
      mark(storage, false);
      return;
    }
    if (sending || marked()) return;
    sending = true;
    api
      .post('/api/auth/forget')
      .then(
        () => {
          if (last?.enabled === true) mark(storage, true);
        },
        () => {},
      )
      .finally(() => {
        sending = false;
      });
  });
}
