import type { QueryClient } from '@tanstack/react-query';
import type { AuthStatus, LockAfter } from '../../../shared/auth.ts';
import type { PasskeyLoginOptions } from '../../../shared/passkey.ts';
import { getAssertion } from '../lib/passkey.ts';
import { pageHidden } from '../lib/pageVisibility.ts';
import { forgetResourceTimings, watchResourceTimings } from '../lib/resourceTimings.ts';
import { errorMessage } from '../queryClient.ts';
import { ApiError, api, giveUpRequests, isLockedError, onLocked } from './client.ts';

// The password lock on the client: what the server says of this browser, the purge as the dashboard locks (A14), and
// the lock's own requests (log in, Lock now, and the Settings forms). Their hooks for React are in authHooks.ts.

/** What the gate decides the page by. */
export type AuthView = {
  /** The server's last answer about this browser, or null before its first one. */
  status: AuthStatus | null;
  /**
   * The page went out of sight while the lock was on and unlocked: the session may have ended meanwhile, so nothing of
   * the library shows again until the status has been read again (A14).
   */
  veiled: boolean;
  /** Why the latest status read failed, until one succeeds or the server answers a logout or a login. */
  error: string | null;
  /**
   * Lock now locked the page, but this page could not reach the server since, so this browser's session may still be
   * live there. The page stays locked, as does every tab that shares its storage, until a logout gets through (tried
   * again on its own, and before every status read) or a login replaces the session.
   */
  logoutOwed: boolean;
};

export type Auth = {
  getSnapshot(): AuthView;
  subscribe(listener: () => void): () => void;
  /**
   * Reads the status again (after the logout Lock now still owes). One that says locked forgets everything first.
   * Resolves to how it ended (see ReadOutcome): the lock screen's Try again says when it failed.
   */
  refresh(): Promise<ReadOutcome>;
  /** The dashboard is locked: the app forgets everything it holds, and the status reads locked. */
  lock(): void;
  /** The page goes out of sight: with the lock on, it stays veiled until the next status read (A14). */
  veil(): void;
  /**
   * Logs in; the status read after it opens the page. A lock turned off meanwhile just opens it. Rejects when the page
   * still cannot open: the browser did not keep the session, or the status could not be read.
   */
  login(password: string): Promise<void>;
  /**
   * Logs in with a passkey (Touch ID): the challenge, the browser's prompt, then the login as `login` makes it. Rejects
   * as `login` does, and when the prompt is cancelled (a PasskeyError).
   */
  loginWithPasskey(): Promise<void>;
  /** Lock now: locks the page at once, then logs this browser out; a logout that fails is owed (see `logoutOwed`). */
  lockNow(): Promise<void>;
  enable(newPassword: string): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  setLockAfter(currentPassword: string, lockAfter: LockAfter): Promise<void>;
  disable(currentPassword: string): Promise<void>;
  /** Stops listening (for LOCKED answers, and to the other tabs) and retrying: the tests. The app keeps its one. */
  dispose(): void;
};

export type AuthOptions = {
  /** What else the page holds of the library, forgotten with the query client: the toasts, notes, the import's job. */
  forget?: () => void;
  /**
   * Where a logout that is owed is kept: `localStorage`, which every tab of the dashboard shares, as they share the
   * session cookie. A new tab, an open one and a reload all owe it then, not just the tab that pressed Lock now.
   */
  storage?: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** The window: it hears another tab's Lock now (a `storage` event) and the network coming back (`online`). */
  win?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Runs `run` once, `ms` from now; returns what calls it off. The tests' clock. */
  later?: (run: () => void, ms: number) => () => void;
  /** Epoch ms now: how old another tab's login under way is. */
  now?: () => number;
  /** Whether the page is out of sight: an answer that comes then keeps the veil until the page shows again. */
  hidden?: () => boolean;
  /**
   * This page turned the lock on, and the status after it has been read (whether or not that read got through). Settings
   * said first what that does to the notes this browser keeps (A14b).
   */
  turnedOn?: () => void;
  /** This page's enable or login got through, and cleared this origin's cache (A12, A12a): told before its read. */
  cacheCleared?: () => void;
};

/** Whether `status` says this browser is locked out: the lock on and no live session here. */
export const isLockedOut = (status: AuthStatus | null): boolean => status !== null && status.enabled && !status.unlocked;

/** Whether `err` is the dashboard server's own refusal: it was reached (not a proxy's 502, nor no answer at all). */
const answered = (err: unknown): boolean =>
  err instanceof ApiError && err.code !== 'NETWORK' && err.code !== 'HTTP_ERROR';

/** The `localStorage` key of a logout that Lock now could not get through yet: when Lock now was pressed (epoch ms). */
const LOGOUT_OWED_KEY = 'igd.logoutOwed';
/** The `localStorage` key of a login under way in some tab: when it was sent (epoch ms), and by which (see `login`). */
const LOGIN_KEY = 'igd.loginAt';
/**
 * How long a login under way holds the owed logout back, at most: one sent then could end the session the login makes.
 * A login whose tab closed before it was answered leaves its mark behind, which counts for no longer than this.
 */
const LOGIN_HOLD_MS = 30_000;
/** How long an owed logout waits before it is tried again, after each failure in a row: then every 30 s. */
const RETRY_MS = [5_000, 10_000, 20_000, 30_000];
/**
 * How long a lock is held at most (A14c), the change still under way or not: then the page locks. Chrome held an
 * enable's answer about 2.5 s while it cleared its cache.
 */
const HOLD_MS = 10_000;

/** The password was accepted, but the status read after it still says locked: the session cookie was not kept. */
export const SESSION_NOT_KEPT = 'The password is right, but this browser did not keep the session.';

/**
 * How a status read ended: answered (`read`); overtaken by a newer read or a lock, held back by a login under way, or
 * a locked answer held by a change under way (`stale`: nothing failed, something else decides); or `failed`, the owed
 * logout or the read itself (`error` says why).
 */
export type ReadOutcome = 'read' | 'stale' | 'failed';

/** Runs `run` once, `ms` from now; returns what calls it off. */
export const timeout = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * The lock's state for this page, outside React like the toasts, so that the API client can lock the page from any
 * request. The first LOCKED answer anywhere, Lock now, and a status that reads locked all do the same (A14): every API
 * request on its way is given up (A14d), the query client is emptied (every query and mutation, the library's data
 * with them), `forget` empties the rest, and the status reads locked, so the gate unmounts the app for the lock
 * screen. When the page opens again, the query client is emptied once more before the app mounts.
 *
 * Status reads can overlap (the page shown again, a refused event stream, a login), and each lock or veil can make an
 * earlier read out of date: only the answer to the latest read decides what the page shows, and none made before a
 * lock or a veil. An answer that says locked purges all the same (A14e). Under the veil, a read that fails locks the
 * page (A14f).
 *
 * Lock now locks the page first and tells the server after. Until the server has ended the session, this browser owes
 * it a logout. That is kept in `storage`, which every tab shares as they share the session cookie, so that no tab can
 * open on the session it was meant to end:
 *  - a page that finds a logout owed is locked: at once in the tabs already open (the `storage` event), and in a new
 *    tab or a reload at its first status read;
 *  - every status read sends the logout first, and reads nothing while it fails;
 *  - while it fails, it is tried again on its own, sooner when the network comes back, so the session ends soon after
 *    the server is back without anyone touching the page.
 * A logout that gets through (or finds no session: LOCKED) settles it, and so does a login, whose session is the new
 * one. While a login is under way in any tab, no logout is sent: it could end the session the login makes.
 *
 * Enable, a new password and a new lock-after commit on the server before their new cookie reaches the browser, so
 * meanwhile this page's own requests are refused as LOCKED, and a status read can say locked. While one of the three
 * is under way here, neither locks the page (A14c): the lock is held, for HOLD_MS at most, and the status read after
 * the change decides. What the held locks refused is fetched again once they are settled.
 */
export function createAuth(qc: QueryClient, options: AuthOptions = {}): Auth {
  const {
    forget = () => {},
    storage = () => window.localStorage,
    win = typeof window === 'undefined' ? null : window,
    later = timeout,
    now = Date.now,
    hidden = pageHidden,
    turnedOn = () => {},
    cacheCleared = () => {},
  } = options;
  /** `key` in the shared storage; null when it is not there, or the storage is blocked. */
  const peek = (key: string): string | null => {
    try {
      return storage().getItem(key);
    } catch {
      return null;
    }
  };
  /** Writes `value` at `key`, or removes it (null). False when the storage is blocked or full. */
  const put = (key: string, value: string | null): boolean => {
    try {
      if (value === null) storage().removeItem(key);
      else storage().setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };

  /** A logout this page owes that the storage could not keep: only this page knows of it, for as long as it lives. */
  let owedHere = false;
  /** Whether this browser owes the server a logout: Lock now, in this tab or another, has not got it through yet. */
  const owed = (): boolean => owedHere || peek(LOGOUT_OWED_KEY) !== null;
  /** Logins on their way in this page. */
  let loggingIn = 0;
  /** Whether a login is under way, in this tab or another (its mark, for at most LOGIN_HOLD_MS). */
  const loginUnderWay = (): boolean => {
    if (loggingIn > 0) return true;
    const at = Number(peek(LOGIN_KEY));
    return at > 0 && Math.abs(now() - at) < LOGIN_HOLD_MS;
  };
  let view: AuthView = { status: null, veiled: false, error: null, logoutOwed: false };
  /** Counts status reads, logouts, locks and veils: an answer to a read older than the latest of them is ignored. */
  let latest = 0;
  // Told first of every change: while the page is locked out, the browser keeps no list of what it loads (A12c).
  const listeners = new Set<() => void>([watchResourceTimings(() => isLockedOut(view.status))]);
  /** Calls off the retry that is waiting, if one is. */
  let callOff: (() => void) | null = null;
  /** Retries in a row that found the server still out of reach: each waits longer than the one before. */
  let retries = 0;
  let disposed = false;
  /** Enable, new password and new lock-after requests of this page on their way: their cookie has not come yet. */
  let sending = 0;
  /** Those changes whose status read has not decided yet: a lock that comes meanwhile is held (A14c). */
  let changes = 0;
  /** Locks held so far: LOCKED answers, and locked answers to status reads sent while a change was on its way. */
  let signals = 0;
  /** How many of them are settled: by a lock, or by an open answer to a status read sent after they came. */
  let settled = 0;
  const held = (): boolean => signals > settled;
  /** Whether a lock that comes now is held: a change is under way here, and the page is not locked already. */
  const holding = (): boolean => changes > 0 && !isLockedOut(view.status);
  /** Calls off the wait (HOLD_MS) after which a lock still held locks the page; set while one is held. */
  let holdEnds: (() => void) | null = null;
  /** Lock nows so far, in this tab or another: a change that goes through after one brings a session none ended. */
  let lockNows = 0;
  /** The latest status read sent with no change on its way that said open: the session was live after it was sent. */
  let liveAt = 0;

  const change = (next: Partial<AuthView>) => {
    view = { ...view, ...next };
    for (const listener of [...listeners]) listener();
  };

  const stopRetrying = () => {
    callOff?.();
    callOff = null;
    retries = 0;
  };

  /** While the logout is owed, tries it again after a while, on its own; waits longer after each failure in a row. */
  const retryLater = () => {
    if (callOff !== null || disposed || !owed()) return;
    const ms = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
    retries += 1;
    callOff = later(() => {
      callOff = null;
      if (owed()) void read();
    }, ms);
  };

  /** Nothing is owed: the server answered, here or in another tab. What failed tries said goes too (A14f's notice). */
  const owedNoMore = () => {
    stopRetrying();
    if (view.logoutOwed || view.error !== null) change({ logoutOwed: false, error: null });
  };

  const owe = (value: boolean) => {
    // A new value each time, so that every other tab hears every Lock now. Kept here only when storage refuses it.
    owedHere = !put(LOGOUT_OWED_KEY, value ? String(now()) : null) && value;
    if (!value) owedNoMore();
  };

  const endHold = () => {
    holdEnds?.();
    holdEnds = null;
  };

  /** A lock comes while a change of this page is under way: held, for HOLD_MS at most. */
  const hold = () => {
    signals += 1;
    holdEnds ??= later(() => {
      holdEnds = null;
      if (held()) lock();
    }, HOLD_MS);
  };

  /**
   * An open answer to a status read: the locks held before it was sent are settled, since the session was live after
   * them. Once none is held, what they refused is fetched again, or a list would go on saying the dashboard is locked.
   */
  const settle = (before: number) => {
    if (before <= settled) return;
    settled = before;
    if (held()) return;
    endHold();
    void qc.invalidateQueries({ predicate: (query) => isLockedError(query.state.error) });
  };

  const purge = () => {
    settled = signals; // the page locks: nothing is held any more
    endHold();
    giveUpRequests(); // no answer that comes after this reaches the page (A14d)
    qc.clear();
    forget();
    forgetResourceTimings(); // nor does the page keep a list of the addresses it loaded, thumbnails among them (A12c)
  };

  function lock(): void {
    purge();
    // Locked already by an earlier LOCKED: the status stays, so that a status read under way (a login's) counts.
    if (isLockedOut(view.status)) return;
    latest += 1;
    // As the server answers a browser it keeps out: nothing of the lock's settings (A11a), but whether it has a passkey,
    // which it tells this computer locked or not, so that the lock screen offers it with no status read.
    const passkeys = view.status?.passkeys === true ? { passkeys: true as const } : {};
    change({ status: { enabled: true, unlocked: false, ...passkeys }, veiled: false, error: null });
  }

  /** Ends this browser's session on the server. Null once it has, or there was none (LOCKED); else why it failed. */
  async function logOut(): Promise<string | null> {
    try {
      await api.post('/api/auth/logout');
    } catch (err) {
      if (!isLockedError(err)) return errorMessage(err);
    }
    owe(false);
    return null;
  }

  async function read(): Promise<ReadOutcome> {
    // Read again before each send: another tab may have settled it, or a login there may be under way.
    if (owed()) {
      if (!isLockedOut(view.status)) lock(); // a page that finds a logout owed is locked, whatever it showed
      if (loginUnderWay()) {
        retryLater();
        return 'stale'; // the login's own read decides
      }
      const tried = ++latest;
      const failure = await logOut();
      if (failure !== null) {
        if (owed() && tried === latest) change({ error: failure, logoutOwed: true });
        retryLater();
        return 'failed';
      }
    }
    const asked = ++latest;
    // A read sent while a change is on its way may say locked just because the change's cookie has not come yet: then
    // the lock is held (A14c). One sent after that says open settles the locks held before it was sent.
    const early = sending > 0;
    const before = signals;
    let status: AuthStatus;
    try {
      status = await api.get<AuthStatus>('/api/auth/status');
    } catch (err) {
      if (asked !== latest) return 'stale';
      // Under the veil it fails closed (A14f): the page locks, and nothing of the library waits behind a veil that
      // cannot be lifted. The session is not ended, so a read that says open opens the page again, with no password.
      if (view.veiled && view.status?.enabled === true) lock();
      change({ error: errorMessage(err) });
      return 'failed';
    }
    const lockedOut = isLockedOut(status);
    if (!lockedOut && !early) {
      settle(before); // even overtaken: it changes nothing the page shows
      liveAt = Math.max(liveAt, asked);
    }
    // Sent before the cookie of a change on its way had come, a locked answer may mean only that: held while a change
    // decides, and dropped once a read sent after it, with no change on its way, has said open.
    if (lockedOut && early) {
      if (holding()) {
        hold();
        return 'stale'; // the read after the change decides
      }
      if (liveAt > asked) return 'stale';
    }
    // A locked answer always counts (A14e): it purges even when a newer read, a lock or a veil has made it out of date.
    if (lockedOut) purge();
    if (asked !== latest) return 'stale';
    // Opening after a lock, the app mounts on an empty cache: nothing written into it while locked is kept (A14d).
    if (!lockedOut && isLockedOut(view.status)) qc.clear();
    // An open answer while the page is still out of sight (a refused event stream in a background tab) lifts nothing:
    // the read made as it shows again does.
    change({ status, veiled: !lockedOut && view.veiled && hidden(), error: null });
    return 'read';
  }

  function veil(): void {
    const { status } = view;
    if (status === null || !status.enabled || !status.unlocked) return;
    latest += 1; // a read made while the page was in sight must not lift the veil
    if (!view.veiled) change({ veiled: true, error: null });
  }

  /**
   * A request that changes the lock, then the status read again, which decides what the page shows. A refusal that
   * says the status here was out of date (the lock turned on or off from elsewhere) reads it again too.
   *
   * `holds` (enable, a new password, a new lock-after; A14c): until that read has answered, a lock that comes is held
   * for it to decide. A refused change that held one, its own LOCKED among them, reads at once. A lock that came while
   * the read was on its way may be a late answer to a request sent before the cookie came, or a session ended since:
   * one more read tells, as it does when the read was overtaken by a newer one. A lock still held once the reads are
   * done (one failed, or was overtaken) locks the page. One that goes through after a Lock now (A14a), here or in
   * another tab, brought this browser a session that no logout ended: it is owed one, which the read sends first.
   */
  async function changing(send: () => Promise<unknown>, holds = false): Promise<void> {
    const one = holds ? 1 : 0;
    changes += one;
    sending += one;
    const lockNowsBefore = lockNows;
    let refused = false;
    let refusal: unknown;
    try {
      await send();
    } catch (err) {
      refused = true;
      refusal = err;
      // Its own LOCKED is held as any other (counted here as well as by onLocked, whichever runs first).
      if (holds && isLockedError(err) && holding()) hold();
    }
    sending -= one;
    if (holds && !refused && lockNows !== lockNowsBefore) owe(true);
    try {
      const outdated = refusal instanceof ApiError && (refusal.code === 'ALREADY_ENABLED' || refusal.code === 'NOT_ENABLED');
      if (!refused || outdated || (holds && held())) {
        if ((await read()) !== 'failed' && holds && held()) await read();
      }
    } finally {
      changes -= one;
      if (holds && changes === 0 && held()) lock();
    }
    if (refused) throw refusal;
  }

  /**
   * A login (by password or passkey): `send` asks the server for the session, then the status read after it decides
   * what the page shows. Rejects when the page still cannot open: the browser did not keep the session, or the status
   * could not be read.
   */
  async function logIn(send: () => Promise<unknown>): Promise<void> {
    loggingIn += 1;
    // Marked for the other tabs too, which send no owed logout meanwhile. Removed only if no later login replaced it.
    const mark = `${now()}`;
    put(LOGIN_KEY, mark);
    try {
      try {
        await send().then(cacheCleared);
      } catch (err) {
        // Refused by the server itself (a wrong password, say): it can be reached, whatever a read said before.
        if (answered(err) && view.error !== null) change({ error: null });
        // Turned off from elsewhere (another browser, or npm run password:reset): there is nothing to unlock, and
        // turning it off ended every session, the one a logout was owed for among them.
        if (!(err instanceof ApiError && err.code === 'NOT_ENABLED')) throw err;
      }
      // The browser's session is the new one (or there is none): nothing is owed any more. Settled before the mark
      // goes, so that no tab ever finds the logout owed and no login under way while the new session stands.
      owe(false);
    } finally {
      loggingIn -= 1;
      if (peek(LOGIN_KEY) === mark) put(LOGIN_KEY, null);
    }
    const outcome = await read();
    if (outcome === 'failed') throw new Error(view.error ?? errorMessage(null));
    if (outcome === 'read' && isLockedOut(view.status)) throw new Error(SESSION_NOT_KEPT);
  }

  // Lock now in another tab: this one locks with it at once, and tries the logout too if it is still owed a while
  // later. A logout that got through there, or a login, settles it here as well.
  const heard = (event: Event) => {
    const { key, newValue } = event as StorageEvent;
    if (key !== LOGOUT_OWED_KEY) return;
    if (newValue !== null) {
      lockNows += 1;
      lock();
      retryLater();
    } else if (!owed()) owedNoMore();
  };
  // The network is back: an owed logout is tried at once, not at the end of its wait.
  const online = () => {
    if (!owed()) return;
    stopRetrying();
    void read();
  };
  win?.addEventListener('storage', heard);
  win?.addEventListener('online', online);
  // The first LOCKED answer locks the page, unless a change of this page holds it.
  const unheard = onLocked(() => {
    if (holding()) hold();
    else lock();
  });

  return {
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh: read,
    lock,
    veil,
    login: (password) => logIn(() => api.post('/api/auth/login', { password })),
    async loginWithPasskey() {
      let options: PasskeyLoginOptions;
      try {
        options = await api.post<PasskeyLoginOptions>('/api/auth/passkey/login/options');
      } catch (err) {
        // Turned off from elsewhere: nothing to unlock, so the status read opens the page.
        if (!(err instanceof ApiError && err.code === 'NOT_ENABLED')) throw err;
        await read();
        return;
      }
      const assertion = await getAssertion(options);
      await logIn(() => api.post('/api/auth/passkey/login', assertion));
    },
    async lockNow() {
      lockNows += 1;
      owe(true); // before anything: every tab, and a reload, owes it while the logout is on its way
      lock();
      const failure = await logOut();
      if (failure !== null && owed()) {
        change({ logoutOwed: true });
        retryLater();
      }
    },
    async enable(newPassword) {
      await changing(() => api.post('/api/auth/enable', { newPassword }).then(cacheCleared), true);
      turnedOn();
    },
    changePassword: (currentPassword, newPassword) => changing(() => api.post('/api/auth/change', { currentPassword, newPassword }), true),
    setLockAfter: (currentPassword, lockAfter) => changing(() => api.put('/api/auth/lock-after', { currentPassword, lockAfter }), true),
    disable: (currentPassword) => changing(() => api.post('/api/auth/disable', { currentPassword })),
    dispose() {
      disposed = true;
      unheard();
      win?.removeEventListener('storage', heard);
      win?.removeEventListener('online', online);
      stopRetrying();
      endHold();
    },
  };
}
