import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { ReactNode, Ref, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Auth } from '../api/auth.ts';
import { AuthContext } from '../api/authHooks.ts';
import { watchReturns } from '../lib/pageReturns.ts';
import { shutOut, watchChildren } from '../lib/shutOut.ts';
import { useLockActivity } from '../state/useLockActivity.ts';
import { LockScreen } from './LockScreen.tsx';
import { Logo } from './Logo.tsx';
import { outlineButton } from './importUi.tsx';

/**
 * The logo alone on the canvas, while the status is read; if the read failed, why, and Try again, which takes the
 * focus. `over`: on top of the veiled app, and of whatever it opened on `document.body` (the post popup, a picker).
 */
function Waiting({ error, onRetry, over = false, ref }: {
  error: string | null;
  onRetry: () => void;
  over?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className={`${over ? 'fixed inset-0 z-[1000]' : 'min-h-dvh'} grid place-items-center bg-canvas ps-4 pe-4 text-fg`}>
      <div className="flex flex-col items-center gap-4">
        <Logo className="size-16" />
        {error !== null && (
          <div role="alert" className="flex flex-col items-center gap-3 text-center text-sm">
            <p className="wrap-anywhere">{error}</p>
            <button type="button" autoFocus onClick={onRetry} className={outlineButton}>
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * While the veil is up, everything on the page but the veil is inert: the app's wrapper (made so by the gate), and
 * every other child of `document.body` (the post popup and the pickers are portals there), those mounted while it is
 * up included (see shutOut). No key, focus, screen reader, selection or find in the page reaches the library behind
 * it. The veil takes the focus with it, also from a portal that took it as it mounted under the veil; when it lifts
 * onto the same page, the focus goes back to what had it (`focusBefore`), if nothing else has taken it since.
 */
function useVeil(veiled: boolean, overlay: RefObject<HTMLElement | null>, focusBefore: RefObject<Element | null>): void {
  useLayoutEffect(() => {
    if (!veiled) {
      const before = focusBefore.current;
      focusBefore.current = null;
      const active = document.activeElement;
      const lost = active === null || active === document.body;
      if (lost && before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
      return;
    }
    const veil = overlay.current;
    if (veil === null) return;
    return shutOut(document.body, veil, watchChildren, {
      active: () => document.activeElement,
      back: () => (veil.querySelector('button') ?? veil).focus({ preventScroll: true }),
    });
  }, [veiled, overlay, focusBefore]);
}

/**
 * What the page shows, from the lock's status (A14): the logo alone until the server has answered, the lock screen
 * and nothing else while this browser is locked out (the app is not mounted, so no query or event stream runs), and
 * the app otherwise. While the lock is on, the person's input keeps the session alive (A9), and none for the idle
 * limit locks the page (A9a).
 *
 * The status is read again whenever the page shows again. While the lock is on, a page going out of sight is veiled
 * first, so that when it comes back nothing of the library shows until the server says this browser is still
 * unlocked. The app stays mounted under the veil, invisible and inert, keeping its scroll positions and uploads.
 */
export function AuthGate({ auth, children }: { auth: Auth; children: ReactNode }) {
  const { status, veiled, error } = useSyncExternalStore(auth.subscribe, auth.getSnapshot, auth.getSnapshot);
  const overlay = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<Element | null>(null);
  useEffect(() => {
    void auth.refresh();
    return watchReturns(
      { doc: document, win: window },
      {
        // Committed at once: a page put in the back/forward cache is frozen right after `pagehide`. What had the focus
        // is noted first, since the veil takes it.
        hide: () => {
          const active = document.activeElement;
          flushSync(() => auth.veil());
          if (auth.getSnapshot().veiled && focusBefore.current === null) focusBefore.current = active;
        },
        show: () => void auth.refresh(),
      },
    );
  }, [auth]);
  useVeil(veiled, overlay, focusBefore);
  useLockActivity(status, auth);

  const retry = () => void auth.refresh();
  let page: ReactNode;
  if (status === null) page = <Waiting error={error} onRetry={retry} />;
  else if (!status.unlocked) page = <LockScreen />;
  else
    page = (
      <>
        <div className={veiled ? 'contents invisible' : 'contents'} inert={veiled}>
          {children}
        </div>
        {veiled && <Waiting ref={overlay} error={error} onRetry={retry} over />}
      </>
    );
  return <AuthContext value={auth}>{page}</AuthContext>;
}
