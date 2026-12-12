import { useEffect, useRef, useState } from 'react';
import type { FormEvent, Ref } from 'react';
import { DEFAULT_LOCK_AFTER, LOCK_AFTER, isLockAfter } from '../../../../shared/auth.ts';
import type { LockAfter } from '../../../../shared/auth.ts';
import {
  useAuthView,
  useChangePassword,
  useDisableLock,
  useEnableLock,
  useLockNow,
  useSetLockAfter,
} from '../../api/authHooks.ts';
import { UNSAVED_NOTES_WHILE_LOCKED, fileVaultLine, newPasswordCheck, unsavedNotesOnLock } from '../../lib/lockCopy.ts';
import { loopbackAddress, secureContext } from '../../lib/secureContext.ts';
import { noteDrafts } from '../../state/noteDrafts.ts';
import { Spinner, card, outlineButton } from '../importUi.tsx';
import { Buttons, CurrentPasswordForm, NewPassword, PasswordField, PasswordForm, Refusal, retypeAfter, useRefusal } from '../passwordUi.tsx';
import { Passkeys } from './Passkeys.tsx';

const label = 'w-36 shrink-0 text-sm text-muted';
const LOCK_AFTER_OPTIONS = Object.keys(LOCK_AFTER) as LockAfter[];

/** Which form is open: one at a time, so there is never more than one password to type. */
export type Form = 'enable' | 'disable' | 'change' | 'lockAfter' | 'passkey' | null;
/** A form that did what it was for, with what to say about it. */
export type Done = (notice: string) => void;

/** The id of the warning that turning the lock on deletes the notes this browser keeps (see EnableForm). */
const UNSAVED_WARNING_ID = 'enable-unsaved-notes';

/** The id of the warning that turning the lock off, while phone access is on, opens the library to the network. */
const PHONE_ACCESS_WARNING_ID = 'disable-phone-access';

/**
 * Under Lock after, for the options whose cookie ends with the browser session (A7a): Chrome restores those cookies
 * when it continues where it left off, so a closed browser is not promised.
 */
const SESSION_COOKIE_NOTE =
  'It also locks when the browser closes, unless the browser reopens your last session, and after 12 hours at most.';

/**
 * What a page on plain http (a phone over Wi-Fi) shows instead of the switch, Lock after and Change password (L6), with
 * this computer's own address (L13).
 */
const changedOnTheMac = (address: string) =>
  `The password lock can be turned on, off or changed only on the computer this dashboard runs on, at ${address}.`;

/**
 * What the lock being off means: on a page on this computer; on a page on plain http, which is not on it, where anyone on
 * the same network can open the dashboard (L11); and on this computer while phone access is on, where they can too (L12).
 */
const LOCK_OFF = {
  onThisMac: 'Anyone who can open this page on this computer can see your library.',
  onTheNetwork:
    'The password lock is off, so anyone on this network can open the dashboard and see and change your library.',
  withPhoneAccess:
    'The password lock is off and phone access is on, so anyone on this network can open the dashboard and see and ' +
    'change your library.',
};

/** What turning the lock off lets others do, said as the lock-off card says it (L12). */
const TURNING_OFF = {
  onThisMac: 'Turning the lock off lets anyone who can open this page on this computer see your library.',
  withPhoneAccess:
    'Phone access is on, so turning the lock off lets anyone on this network open the dashboard and see and change ' +
    'your library.',
};

/**
 * The Require a password switch. It shows where the lock is going: its form then confirms with a password. Beside it,
 * what the last form did, announced. `describedBy`: the warning its form shows, while it shows one (see EnableForm and
 * DisableForm).
 */
function LockSwitch({ checked, onToggle, notice, describedBy, ref }: {
  checked: boolean;
  onToggle: () => void;
  notice: string | null;
  describedBy?: string;
  ref: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span id="lock-switch-label" className="text-sm font-medium">
        Require a password
      </span>
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby="lock-switch-label"
        aria-describedby={describedBy}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked ? 'border-accent bg-accent' : 'border-line bg-raised'
        }`}
      >
        <span
          aria-hidden
          className={`inline-block size-4 rounded-full shadow transition-transform ${
            checked ? 'bg-on-accent ltr:translate-x-6 rtl:-translate-x-6' : 'bg-muted ltr:translate-x-1 rtl:-translate-x-1'
          }`}
        />
      </button>
      <span role="status" className="text-sm text-muted">
        {notice}
      </span>
    </div>
  );
}

/**
 * Turning the lock on: a new password, twice. The browser that turns it on stays unlocked. The notes it keeps because
 * their save failed are deleted as the lock goes on (noteSessions.ts): the form says how many first (`unsaved`, worked
 * out by the section as the form opens). The switch and Turn on lock are both tied to that warning.
 */
function EnableForm({ unsaved, onDone, onCancel }: { unsaved: string | null; onDone: Done; onCancel: () => void }) {
  const enable = useEnableLock();
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { now, waiting } = useRefusal(enable.error, 'enable-refusal');
  const ok = newPasswordCheck(next, confirm).ok;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ok || enable.isPending || waiting) return;
    try {
      await enable.mutateAsync(next);
      onDone('The lock is on. This browser stays unlocked.');
    } catch {
      // Shown below the fields.
    }
  };
  return (
    <PasswordForm intro="Choose the password the dashboard will ask for. This browser stays unlocked." onSubmit={submit}>
      {unsaved !== null && (
        <p id={UNSAVED_WARNING_ID} className="text-sm">
          {unsaved}
        </p>
      )}
      <NewPassword id="enable" next={next} confirm={confirm} onNext={setNext} onConfirm={setConfirm} autoFocus />
      <Refusal id="enable-refusal" error={enable.error} now={now} />
      <Buttons
        submit="Turn on lock"
        pending={enable.isPending}
        disabled={!ok || waiting}
        onCancel={onCancel}
        describedBy={unsaved !== null ? UNSAVED_WARNING_ID : undefined}
      />
    </PasswordForm>
  );
}

/** A new password: the current one, then the new one twice. Every other browser is locked out by it. */
function ChangeForm({ onDone, onCancel }: { onDone: Done; onCancel: () => void }) {
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const { now, waiting, describedBy, invalid } = useRefusal(change.error, 'change-refusal');
  const ok = current !== '' && newPasswordCheck(next, confirm).ok;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ok || change.isPending || waiting) return;
    try {
      await change.mutateAsync({ currentPassword: current, newPassword: next });
      onDone('Password changed. Other browsers are locked until they enter it, and passkeys were removed.');
    } catch (err) {
      retypeAfter(err, field); // shown below the fields
    }
  };
  // A refusal of the current password (wrong, or too many tries) is tied to its field; one of the new password is not.
  return (
    <PasswordForm intro="Other browsers will need the new password, and every passkey is removed. This one stays unlocked." onSubmit={submit}>
      <PasswordField
        ref={field}
        id="change-current"
        label="Current password"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        autoFocus
        describedBy={invalid ? describedBy : undefined}
        invalid={invalid}
      />
      <NewPassword id="change" next={next} confirm={confirm} onNext={setNext} onConfirm={setConfirm} />
      <Refusal id="change-refusal" error={change.error} now={now} />
      <Buttons submit="Change password" pending={change.isPending} disabled={!ok || waiting} onCancel={onCancel} />
    </PasswordForm>
  );
}

/**
 * Turning the lock off, with the current password. While phone access is on, what it says is a warning: Turn off lock
 * is tied to it, and so is the switch (see SecuritySection). Exported for its test.
 */
export function DisableForm({ onDone, onCancel }: { onDone: Done; onCancel: () => void }) {
  const disable = useDisableLock();
  const { status } = useAuthView();
  const phoneAccess = status?.phoneAccess === true;
  return (
    <CurrentPasswordForm
      id="disable"
      intro={phoneAccess ? TURNING_OFF.withPhoneAccess : TURNING_OFF.onThisMac}
      introId={phoneAccess ? PHONE_ACCESS_WARNING_ID : undefined}
      submit="Turn off lock"
      mutation={disable}
      run={(current) => disable.mutateAsync(current)}
      notice="The lock is off."
      onDone={onDone}
      onCancel={onCancel}
    />
  );
}

/** A new lock-after, with the current password. Every other browser is locked out by it. */
function LockAfterForm({ choice, onDone, onCancel }: { choice: LockAfter; onDone: Done; onCancel: () => void }) {
  const setLockAfter = useSetLockAfter();
  return (
    <CurrentPasswordForm
      id="lock-after"
      intro={`Lock after: ${LOCK_AFTER[choice].label}. Enter your password to save it. Other browsers will need the password again.`}
      submit="Save"
      mutation={setLockAfter}
      run={(current) => setLockAfter.mutateAsync({ currentPassword: current, lockAfter: choice })}
      notice="Saved. Other browsers are locked until they enter the password."
      onDone={onDone}
      onCancel={onCancel}
      autoFocus={false}
    />
  );
}

/** Lock now: this browser's session ends, and the page locks. It asks for no password. */
function LockNow() {
  const lockNow = useLockNow();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className={label}>This browser</span>
      <button type="button" onClick={() => lockNow.mutate()} disabled={lockNow.isPending} className={outlineButton}>
        {lockNow.isPending && <Spinner />}
        Lock now
      </button>
    </div>
  );
}

/**
 * The controls of a lock that is on: turning it off (once the switch is flipped), when it locks, Lock now, and a new
 * password. Each form starts afresh when it opens, with no error left from before.
 */
function LockOn({ lockAfter, form, open, close, onDone, selectRef, changeRef, passkeyRef }: {
  lockAfter: LockAfter;
  form: Form;
  open: (form: Form) => void;
  close: () => void;
  onDone: Done;
  /** The controls that open the lock-after and the new password forms, which the focus goes back to. */
  selectRef: Ref<HTMLSelectElement>;
  changeRef: Ref<HTMLButtonElement>;
  passkeyRef: Ref<HTMLButtonElement>;
}) {
  const [choice, setChoice] = useState<LockAfter | null>(null);
  const choosing = form === 'lockAfter' && choice !== null;
  const shown = choosing ? choice : lockAfter;
  const noted = !LOCK_AFTER[shown].persistent;
  // Choosing the option in effect again is no change: the form for the password goes, and the focus stays.
  const pick = (value: string) => {
    if (!isLockAfter(value)) return;
    setChoice(value === lockAfter ? null : value);
    open(value === lockAfter ? null : 'lockAfter');
  };
  return (
    <>
      {form === 'disable' && <DisableForm onDone={onDone} onCancel={close} />}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <label htmlFor="lock-after" className={label}>
          Lock after
        </label>
        <select
          ref={selectRef}
          id="lock-after"
          value={shown}
          onChange={(e) => pick(e.target.value)}
          aria-describedby={noted ? 'lock-after-note' : undefined}
          className="min-w-0 rounded-md border border-line bg-canvas ps-2 pe-2 py-1 text-sm"
        >
          {LOCK_AFTER_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {LOCK_AFTER[option].label}
            </option>
          ))}
        </select>
      </div>
      {noted && (
        <p id="lock-after-note" className="text-xs text-muted">
          {SESSION_COOKIE_NOTE}
        </p>
      )}
      {choosing && <LockAfterForm key={choice} choice={choice} onDone={onDone} onCancel={close} />}
      <LockNow />
      {form === 'change' ? (
        <ChangeForm onDone={onDone} onCancel={close} />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span className={label}>Password</span>
          <button ref={changeRef} type="button" onClick={() => open('change')} className={outlineButton}>
            Change password
          </button>
        </div>
      )}
      <Passkeys form={form} open={open} close={close} onDone={onDone} addRef={passkeyRef} />
    </>
  );
}

/**
 * Password lock: the switch that turns it on (with a new password) and off (with the current one), when it locks, Lock
 * now, a new password, and whether FileVault encrypts the disk. What the lock protects, and what it does not, is said
 * as A1 rules: never more. Every error shows in its form, beside what was typed. A page on plain http (a phone over
 * Wi-Fi) offers nothing that asks for a password, which the server takes only from this computer (L4), and says so (L6);
 * with the lock off, it says that anyone on its network can open the dashboard (L11). So does this computer's page while
 * phone access is on (L12).
 */
export function SecuritySection() {
  const { status } = useAuthView();
  const [form, setForm] = useState<Form>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** What the enable form warns of, worked out as it opens: the drafts that turning the lock on deletes. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const passkeyRef = useRef<HTMLButtonElement>(null);
  // A form that closes (done or cancelled) takes its buttons with it: once it has gone, the focus goes back to what
  // opened it. The switch for turning the lock on or off, the select for a lock-after, the button for a new password.
  const closed = useRef<Form>(null);
  useEffect(() => {
    if (form !== null || closed.current === null) return;
    const opener =
      closed.current === 'lockAfter'
        ? selectRef
        : closed.current === 'change'
          ? changeRef
          : closed.current === 'passkey'
            ? passkeyRef
            : switchRef;
    closed.current = null;
    opener.current?.focus();
  }, [form]);
  if (status === null) return null;
  const { enabled } = status;
  const secure = secureContext();
  const open = (next: Form) => {
    setNotice(null);
    setUnsaved(next === 'enable' ? unsavedNotesOnLock(noteDrafts.count()) : null);
    setForm(next);
  };
  const close = () => {
    closed.current = form;
    setForm(null);
  };
  const done: Done = (message) => {
    close();
    setNotice(message);
  };
  const toggle = () => {
    if (form === (enabled ? 'disable' : 'enable')) close();
    else open(enabled ? 'disable' : 'enable');
  };
  // The warning the open form shows, if it shows one, which the switch is tied to: the notes the enable form says will
  // be deleted, or what the disable form says turning the lock off opens to the network (each only in its own state).
  const warning =
    !enabled && form === 'enable' && unsaved !== null
      ? UNSAVED_WARNING_ID
      : enabled && form === 'disable' && status.phoneAccess === true
        ? PHONE_ACCESS_WARNING_ID
        : undefined;
  return (
    <section aria-labelledby="security-title" className="flex flex-col gap-3">
      <h2 id="security-title" className="text-lg font-semibold tracking-tight">
        Password lock
      </h2>
      <p className="text-sm text-muted">
        The lock keeps your library from anyone who can reach the dashboard or this browser without the password:
        another person at this computer, another user account on it, and web pages. It does not protect the files on disk
        from software running as your own macOS user; FileVault protects the disk when the computer is off or logged out.
        Nor does it clear this browser&apos;s history, which keeps the searches and views you opened, the Instagram pages
        you opened from here, and the post codes of pages visited before this update or opened from an old link or
        bookmark. If you let this browser save the password, anyone using this browser can unlock the dashboard with it.
      </p>
      <div className={`${card} flex flex-col gap-3 ps-4 pe-4 py-4`}>
        {secure ? (
          <LockSwitch
            ref={switchRef}
            checked={enabled ? form !== 'disable' : form === 'enable'}
            onToggle={toggle}
            notice={notice}
            describedBy={warning}
          />
        ) : (
          <p className="text-sm">{changedOnTheMac(loopbackAddress())}</p>
        )}
        {enabled && secure ? (
          <LockOn
            lockAfter={status.lockAfter ?? DEFAULT_LOCK_AFTER}
            form={form}
            open={open}
            close={close}
            onDone={done}
            selectRef={selectRef}
            changeRef={changeRef}
            passkeyRef={passkeyRef}
          />
        ) : enabled ? (
          <LockNow />
        ) : (
          <>
            <p className="text-sm">
              {!secure ? LOCK_OFF.onTheNetwork : status.phoneAccess ? LOCK_OFF.withPhoneAccess : LOCK_OFF.onThisMac}
            </p>
            {form === 'enable' && <EnableForm unsaved={unsaved} onDone={done} onCancel={close} />}
          </>
        )}
        <p className="border-t border-line pt-3 text-sm">{fileVaultLine(status.fileVault)}</p>
        {enabled && (
          <>
            <p className="text-xs text-muted">
              The lock protects the dashboard and its server. PostShelf Bridge keeps syncing while the dashboard is locked.
            </p>
            <p className="text-xs text-muted">{UNSAVED_NOTES_WHILE_LOCKED}</p>
          </>
        )}
      </div>
    </section>
  );
}
