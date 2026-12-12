import type { MutationStatus } from '@tanstack/react-query';
import { useEffect, useReducer, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { isLockedOut } from '../api/auth.ts';
import type { Auth, AuthView } from '../api/auth.ts';
import { useAuth, useAuthView, useLogin, usePasskeyLogin } from '../api/authHooks.ts';
import { atLocalhost, passkeysAtLocalhost, passkeysHere } from '../lib/passkey.ts';
import { loopbackAddress, secureContext } from '../lib/secureContext.ts';
import { errorMessage } from '../queryClient.ts';
import { FingerprintIcon } from './icons.tsx';
import { Logo } from './Logo.tsx';
import { Spinner, outlineButton, solidButton, useFocusOnMount } from './importUi.tsx';
import { PasswordField, Refusal, retypeAfter, useRefusal } from './passwordUi.tsx';

/**
 * What the lock screen says beside the password, if anything: that Lock now's logout is still owed (A14a), or why the
 * status could not be read (A14f) until a login is tried. A login on its way says nothing yet, and one that has
 * answered says how it went itself, so the notice never comes back, and is never announced again, while one runs.
 */
export function lockNotice(
  view: Pick<AuthView, 'logoutOwed' | 'error'>,
  login: MutationStatus,
): 'owed' | 'unreachable' | null {
  if (view.logoutOwed) return 'owed';
  return view.error !== null && login === 'idle' ? 'unreachable' : null;
}

/**
 * What the lock screen says on a page on plain http (a phone over Wi-Fi), where no password is asked for (L6), with
 * this computer's own address (L13).
 */
const opensOnTheMac = (address: string) =>
  `The password lock opens only on the computer this dashboard runs on, at ${address}. To use it from this device, ` +
  'turn the lock off in Settings there.';

/**
 * What Check again says when the page stays locked out (L12). For a server still out of reach, it says what the
 * password screen's Try again says, from this same constant.
 */
const STILL = {
  unreachable: "Still can't reach the server.",
  on: 'The password lock is still on. Turn it off in Settings on the computer, then check again.',
};

/**
 * Check again, on a page on plain http: reads the status again, since the lock may have just been turned off on the
 * Mac, and Safari reads it again on its own only when the page shows again (L11). Resolves to what the status region
 * says then, so that every press answers (L12): a read that opens the page opens it, with nothing to say; a first one
 * that fails says why itself (the status's error, A14f); one that fails while that is shown says the server still
 * cannot be reached; one that reads the page still locked out says the lock is still on. A read that a newer one
 * overtook says nothing: the newer one decides.
 */
export async function checkAgain(auth: Pick<Auth, 'refresh' | 'getSnapshot'>): Promise<string | null> {
  const shown = auth.getSnapshot().error !== null;
  const outcome = await auth.refresh();
  if (outcome === 'failed') return shown ? STILL.unreachable : null;
  return outcome === 'read' && isLockedOut(auth.getSnapshot().status) ? STILL.on : null;
}

/** What a Check again press answered: its words, the view its read left, and which press it was (L12). */
export type Answer = { text: string; view: AuthView; press: number };

/** What a press of Check again reports: that it is checking, then its answer (null: it has none to give). */
export type Checked = 'checking' | Answer | null;

/**
 * One press of Check again: it says it is checking, then reads (checkAgain). Unless a later press has come meanwhile,
 * it then gives its answer, with the view its read left (the one the page shows next) and its press number.
 */
export async function pressCheckAgain(
  auth: Pick<Auth, 'refresh' | 'getSnapshot'>,
  presses: { current: number },
  set: (checked: Checked) => void,
): Promise<void> {
  const press = ++presses.current;
  set('checking');
  const text = await checkAgain(auth);
  if (press === presses.current) set(text === null ? null : { text, view: auth.getSnapshot(), press });
}

/** Where Check again is: whether a press is running, and the last answer, which stays shown while the next one runs. */
export type CheckState = { checking: boolean; answer: Answer | null };

/** Where Check again is once a press has reported `checked`. Exported for its test. */
export const checkStep = (state: CheckState, checked: Checked): CheckState =>
  checked === 'checking' ? { ...state, checking: true } : { checking: false, answer: checked };

/**
 * The status region of the page that takes no password: always in the page, so that what appears in it is announced,
 * and seen only while it says something. It says Check again's last answer while the page still shows the view its
 * read left (L12), and otherwise why the status could not be read, if it could not (A14f). What it says stays while
 * the next press runs. Each answer is a new paragraph, keyed by its press, so it is announced even when it says what
 * the last one said.
 */
export function MacOnlyStatus({ view, answer }: { view: AuthView; answer: Answer | null }) {
  const current = answer !== null && answer.view === view ? answer : null;
  const text = current?.text ?? view.error;
  return (
    <div role="status" className={text !== null ? 'text-center text-sm' : 'sr-only'}>
      {text !== null && (
        <p key={current?.press ?? 'error'} className="wrap-anywhere">
          {text}
        </p>
      )}
    </div>
  );
}

/**
 * What a locked dashboard shows instead of the app (A14): the logo, and nothing of the library, with no query or event
 * stream behind it. A page that is not a secure context (plain http at a network address, as a phone over Wi-Fi opens
 * it) never shows a password field: the server takes a password only from this computer (L4), so it says where the lock
 * opens instead (L6). Any other page asks for the password.
 */
export function LockScreen() {
  return secureContext() ? <PasswordScreen /> : <MacOnlyScreen />;
}

/**
 * The lock screen of a page that takes no password (L6): where the lock opens, and Check again (L11). Nothing else on
 * it can take the focus, so its heading takes it as it mounts, described by that sentence: a screen reader says that
 * the page locked, and why. The status region says why the status could not be read (A14f), and what each Check again
 * found (L12). Only the latest press answers. While one runs, Check again turns busy, as the password screen's Try
 * again does, but stays enabled, so the focus stays on it.
 */
function MacOnlyScreen() {
  const auth = useAuth();
  const view = useAuthView();
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const [{ checking, answer }, set] = useReducer(checkStep, { checking: false, answer: null });
  const presses = useRef(0);
  return (
    <main className="brand-glow grid min-h-dvh place-items-center bg-canvas ps-4 pe-4 py-10 text-fg">
      <div className="flex w-full max-w-sm flex-col items-center gap-6">
        <Logo className="size-16 rounded-[18px] shadow-float" />
        <h1
          ref={heading}
          tabIndex={-1}
          aria-describedby="lock-on-the-mac"
          className="text-xl font-semibold tracking-tight outline-none"
        >
          PostShelf is locked
        </h1>
        <p id="lock-on-the-mac" className="text-center text-sm">
          {opensOnTheMac(loopbackAddress())}
        </p>
        <MacOnlyStatus view={view} answer={answer} />
        <button
          type="button"
          onClick={() => void pressCheckAgain(auth, presses, set)}
          aria-busy={checking ? true : undefined}
          className={outlineButton}
        >
          {checking && <Spinner />}
          Check again
        </button>
      </div>
    </main>
  );
}

/** The hash a page at 127.0.0.1 adds as it sends you to localhost for a passkey: the prompt there comes at once. */
const PASSKEY_HASH = '#passkey';

/**
 * Unlock with a passkey, when the lock has one (the status says so to this computer only). At localhost it asks for Touch
 * ID. At 127.0.0.1, where browsers refuse passkeys, it opens this page at localhost (its own session cookie, so the
 * lock asks again there), which asks for Touch ID as it opens. That first prompt comes with no click: a browser that
 * wants one refuses it, and then the button is there, with nothing said.
 */
function PasskeyUnlock({ disabled }: { disabled: boolean }) {
  const { status } = useAuthView();
  const login = usePasskeyLogin();
  const here = passkeysHere();
  const offered = status?.passkeys === true && (here || passkeysAtLocalhost());
  const asked = useRef(false);
  useEffect(() => {
    if (!offered || !here || asked.current || location.hash !== PASSKEY_HASH) return;
    asked.current = true;
    // The router's own entry state is kept: only the hash goes, so a reload does not ask again.
    history.replaceState(history.state, '', location.pathname + location.search);
    login.mutate(undefined, { onError: () => login.reset() });
  }, [offered, here, login]);
  if (!offered) return null;
  const press = () => {
    if (here) login.mutate();
    else location.assign(atLocalhost(location.href.replace(/#.*$/, '')) + PASSKEY_HASH);
  };
  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center gap-3 text-xs text-muted" aria-hidden>
        <span className="h-px flex-1 bg-line" />
        or
        <span className="h-px flex-1 bg-line" />
      </div>
      <button
        type="button"
        onClick={press}
        disabled={disabled || login.isPending}
        aria-describedby={here ? undefined : 'passkey-elsewhere'}
        className={`${outlineButton} w-full`}
      >
        {login.isPending ? <Spinner /> : <FingerprintIcon />}
        Unlock with passkey
      </button>
      {!here && (
        <p id="passkey-elsewhere" className="text-center text-xs text-muted">
          Opens this page at <span dir="ltr">localhost</span>, where Touch ID works.
        </p>
      )}
      {login.error !== null && (
        <p role="alert" className="text-center text-sm text-danger wrap-anywhere">
          {errorMessage(login.error)}
        </p>
      )}
    </div>
  );
}

/**
 * The lock screen of a page that can take a password (A14): the logo, the password and Unlock, and nothing of the
 * library, with no query or event stream behind it. A wrong password says so, and is selected for the next try; after
 * too many, the wait counts down and Unlock is refused until it is over. Once the password is right, the status read
 * after it opens the app. When Lock now could not reach the server, it says so: the session stays open on the server
 * until a logout gets through, which the page tries again on its own (see createAuth), or at once with Try again. When
 * the status could not be read (the page locked under the veil, A14f), it says why, with Try again, which opens the
 * page with no password if the session is still live; the password field is described by it, since the screen comes
 * with it already there. A Try again that fails says so too, until the next one starts, and keeps the focus it had.
 * The button is described by that line: the focus returns to it in the same commit that adds the line, and a polite
 * update that lands with a focus change is often not read, so the focus return reads it.
 */
function PasswordScreen() {
  const auth = useAuth();
  const view = useAuthView();
  const login = useLogin();
  const [password, setPassword] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const { now, waiting, describedBy, invalid } = useRefusal(login.error, 'lock-refusal');
  const [retrying, setRetrying] = useState(false);
  const [stillOut, setStillOut] = useState(false);
  /** Whether Try again had the focus (a blur to nowhere, as when it is disabled, does not count as leaving it). */
  const tryHadFocus = useRef(false);
  const tryButton = useRef<HTMLButtonElement>(null);
  const shown = lockNotice(view, login.status);
  const unreachable = shown === 'unreachable';
  /** Something to try again: the logout Lock now owes, or the status read. */
  const notice = shown !== null;

  const tryAgain = async () => {
    setRetrying(true);
    setStillOut(false);
    try {
      setStillOut((await auth.refresh()) === 'failed');
    } finally {
      setRetrying(false);
    }
  };
  // The notice goes once the logout gets through or the status is read, by Try again or on its own, and Try again with
  // it: the focus it had goes to the password, not to nowhere.
  useEffect(() => {
    if (notice) return;
    setStillOut(false);
    const active = document.activeElement;
    if (tryHadFocus.current && (active === null || active === document.body)) field.current?.focus();
    tryHadFocus.current = false;
  }, [notice]);
  // Disabled while it runs, Try again drops the focus to nowhere (the body). When it ends with the notice still up (the
  // server still out of reach), the focus goes back to it, unless something else has taken it meanwhile.
  useEffect(() => {
    if (retrying || !notice || !tryHadFocus.current) return;
    const active = document.activeElement;
    if (active === null || active === document.body) tryButton.current?.focus();
  }, [retrying, notice]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password === '' || login.isPending || waiting) return;
    try {
      await login.mutateAsync(password);
    } catch (err) {
      retypeAfter(err, field); // shown below the field
    }
  };

  return (
    <main className="brand-glow grid min-h-dvh place-items-center bg-canvas ps-4 pe-4 py-10 text-fg">
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col items-center gap-6">
        <Logo className="size-16 rounded-[18px] shadow-float" />
        <h1 className="text-xl font-semibold tracking-tight">PostShelf is locked</h1>
        <div className="flex w-full flex-col gap-3">
          <PasswordField
            ref={field}
            id="lock-password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            autoFocus
            describedBy={unreachable ? 'lock-unreachable' : describedBy}
            invalid={invalid}
          />
          <Refusal id="lock-refusal" error={login.error} now={now} />
          <button type="submit" disabled={password === '' || login.isPending || waiting} className={`${solidButton} w-full`}>
            {login.isPending && <Spinner />}
            Unlock
          </button>
        </div>
        <PasskeyUnlock disabled={login.isPending} />
        {/* Always in the page, so that what appears in it is announced. */}
        <div role="status" className={notice ? 'flex flex-col items-center gap-2 text-center text-sm' : 'sr-only'}>
          {notice && (
            <>
              {shown === 'owed' ? (
                <p>
                  Locked, but the server could not be reached, so this browser&apos;s session is still open on it.
                  Trying again on its own.
                </p>
              ) : (
                <p id="lock-unreachable" className="wrap-anywhere">
                  {view.error}
                </p>
              )}
              {stillOut && <p id="lock-still-out">{STILL.unreachable}</p>}
              <button
                ref={tryButton}
                type="button"
                onClick={() => void tryAgain()}
                onFocus={() => (tryHadFocus.current = true)}
                onBlur={(e) => {
                  if (e.relatedTarget !== null) tryHadFocus.current = false;
                }}
                disabled={retrying}
                aria-busy={retrying ? true : undefined}
                aria-describedby={stillOut ? 'lock-still-out' : undefined}
                className={outlineButton}
              >
                {retrying && <Spinner />}
                Try again
              </button>
            </>
          )}
        </div>
        <p className="text-center text-xs text-muted">
          Forgot it? Stop the dashboard and run <code dir="ltr">npm run password:reset</code> in its folder on this computer.
        </p>
      </form>
    </main>
  );
}
