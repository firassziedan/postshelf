import type { QueryClient } from '@tanstack/react-query';
import type { AuthStatus } from '../../../shared/auth.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import { createAuth } from './auth.ts';
import type { Auth } from './auth.ts';
import { queryKeys } from './keys.ts';
import { postOptions } from './postsQueries.ts';
import { card, detailOf, fakeServer, flush, resetHarness } from './testHarness.ts';

// The password lock's client as the tests build it: the way the app builds it, against the harness's fake `fetch`.

export const LOCKED = { error: 'The dashboard is locked.', code: 'LOCKED' };
export const BAD_PASSWORD = { error: "That password isn't right.", code: 'BAD_PASSWORD' };
export const open = (over: Partial<AuthStatus> = {}): AuthStatus => ({ enabled: true, unlocked: true, lockAfter: '8h', fileVault: 'on', ...over });
export const shut: AuthStatus = { enabled: true, unlocked: false };
export const off: AuthStatus = { enabled: false, unlocked: true, lockAfter: '30m', fileVault: 'off' };

/**
 * A browser profile's `localStorage`, in a Map, which its tabs share. `tab()` is one tab of it: its view of the
 * storage, and its window, which hears what the other tabs write as `storage` events, as a browser's windows do (only
 * for a value that changed).
 */
export function memoryStorage() {
  const items = new Map<string, string>();
  const windows = new Set<EventTarget>();
  const tell = (from: EventTarget, key: string, newValue: string | null) => {
    for (const win of windows) if (win !== from) win.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
  };
  return {
    items,
    tab() {
      const win = new EventTarget();
      windows.add(win);
      const storage = () => ({
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (items.get(key) === value) return;
          items.set(key, value);
          tell(win, key, value);
        },
        removeItem: (key: string) => {
          if (!items.delete(key)) return;
          tell(win, key, null);
        },
      });
      return { win, storage };
    },
  };
}

/** The test's clock for the waits a client asks for (its retries): they run only when the test says. */
export function fakeClock() {
  const waiting = new Set<{ run: () => void; ms: number }>();
  return {
    later: (run: () => void, ms: number) => {
      const wait = { run, ms };
      waiting.add(wait);
      return () => void waiting.delete(wait);
    },
    /** The waits asked for that have not run, in ms. */
    waits: () => [...waiting].map((wait) => wait.ms),
    /** The time passes: every wait runs. */
    pass() {
      const due = [...waiting];
      waiting.clear();
      for (const wait of due) wait.run();
    },
  };
}

const made: { qc: QueryClient; auth: Auth }[] = [];

/** Stops every client the tests made and puts the real `fetch` back; call it from `afterEach`. */
export function resetAuthHarness(): void {
  for (const { qc, auth } of made.splice(0)) {
    auth.dispose();
    qc.clear();
  }
  resetHarness();
}

type Tab = {
  /** The browser the tab is in (a new one by default): its tabs share the storage. */
  browser?: ReturnType<typeof memoryStorage>;
  /** Whether the page is out of sight, asked each time. */
  hidden?: () => boolean;
  /** Epoch ms now (the real clock by default). */
  now?: () => number;
  /** Told when this tab has turned the lock on (see AuthOptions). */
  turnedOn?: () => void;
  /** Told when this tab's enable or login got through (see AuthOptions). */
  cacheCleared?: () => void;
};

/**
 * A client as a tab makes it, before its first status read. The purge's `forget` empties the toasts, and counts
 * itself. `clock` runs its retries; `win` is its window, and `storage` its view of the browser's `localStorage`.
 */
export function newTab(options: Tab = {}) {
  const toasts = createToasts();
  const qc = createQueryClient(toasts);
  const clock = fakeClock();
  const { win, storage } = (options.browser ?? memoryStorage()).tab();
  let forgets = 0;
  const auth = createAuth(qc, {
    forget: () => {
      forgets += 1;
      toasts.clear();
    },
    storage,
    win,
    later: clock.later,
    now: options.now,
    hidden: options.hidden ?? (() => false),
    turnedOn: options.turnedOn,
    cacheCleared: options.cacheCleared,
  });
  made.push({ qc, auth });
  const forgotten = () => qc.getQueryCache().getAll().length === 0 && qc.getMutationCache().getAll().length === 0;
  return {
    qc,
    auth,
    toasts,
    clock,
    win,
    storage,
    forgotten,
    forgets: () => forgets,
    shown: () => toasts.getSnapshot().map((t) => t.message),
  };
}

/**
 * A tab whose first status read answered `status`, holding what an open library holds. `server`: the one the other
 * tabs of the test already talk to (a new one by default).
 */
export async function started(status: AuthStatus = open(), options: Tab & { server?: ReturnType<typeof fakeServer> } = {}) {
  const server = options.server ?? fakeServer();
  const tab = newTab(options);
  const first = tab.auth.refresh();
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, status);
  await first;
  tab.qc.setQueryData(queryKeys.counts, { total: 1 });
  tab.qc.setQueryData(postOptions('sc1').queryKey, detailOf(card(1, { captionPreview: 'خبز بلدي' })));
  return { server, ...tab };
}

/** The server out of reach: every request fails as `fetch` does then. */
export function unreachable(): void {
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
}

/** Answers the status read that `run` makes after its own request, and waits for `run`. */
export async function thenStatus(server: ReturnType<typeof fakeServer>, run: Promise<unknown>, status: AuthStatus) {
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, status);
  await run;
}
