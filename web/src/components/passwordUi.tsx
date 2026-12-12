import { useRef, useState } from 'react';
import type { FormEvent, ReactNode, Ref, RefObject } from 'react';
import { ApiError } from '../api/client.ts';
import { newPasswordCheck, refusalMessage, refusalTies, retryAtOf } from '../lib/lockCopy.ts';
import { useNow } from '../state/useNow.ts';
import { Spinner, outlineButton, solidButton } from './importUi.tsx';

// The parts the lock screen and the Settings password forms are made of.

/** The countdown after too many wrong passwords moves every second. */
const TICK_MS = 1000;

type PasswordFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  autoComplete: 'current-password' | 'new-password';
  autoFocus?: boolean;
  /** The ids of what describes the field: its hint, or why it was refused. */
  describedBy?: string;
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
};

/**
 * A password input with its label and a Show toggle (`aria-pressed`) that shows what was typed. Its direction follows
 * what is typed, which may be Arabic.
 */
export function PasswordField({ id, label, value, onChange, onBlur, autoComplete, autoFocus, describedBy, invalid, ref }: PasswordFieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={ref}
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          autoCapitalize="off"
          spellCheck={false}
          dir="auto"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          className="min-w-0 flex-1 rounded-md border border-line bg-canvas ps-3 pe-3 py-1.5 text-sm aria-invalid:border-danger"
        />
        <button
          type="button"
          aria-pressed={shown}
          aria-controls={id}
          aria-label={`Show ${label.toLowerCase()}`}
          onClick={() => setShown((was) => !was)}
          className={outlineButton}
        >
          Show
        </button>
      </div>
    </div>
  );
}

/**
 * A password request's refusal as a form shows it (see {@link Refusal}, given the same `id`): whether its submit is
 * refused until the wait after too many wrong passwords is over, and how its field is tied to what is said (see
 * refusalTies). The clock only ticks while there is such a wait.
 */
export function useRefusal(error: unknown, id: string): { now: number; waiting: boolean; describedBy?: string; invalid: boolean } {
  const retryAt = retryAtOf(error);
  const now = useNow(TICK_MS, retryAt !== null);
  return { now, waiting: retryAt !== null && retryAt > now, ...refusalTies(error, now, id) };
}

/**
 * After a wrong password, the field has the focus with what was typed selected, so the next try replaces it. Anything
 * else leaves the field as it is.
 */
export function retypeAfter(error: unknown, field: RefObject<HTMLInputElement | null>): void {
  if (!(error instanceof ApiError && error.code === 'BAD_PASSWORD')) return;
  field.current?.focus();
  field.current?.select();
}

/**
 * Why a password request was refused, in red, announced when it appears. The wait after too many tries is announced
 * with it, as it stood then; on screen it counts down, silently, so a screen reader is not read a new time every
 * second. A field that `useRefusal` describes by this reads the countdown as it stands when the field is reached.
 */
export function Refusal({ id, error, now }: { id: string; error: unknown; now: number }) {
  const message = refusalMessage(error, now);
  // The wait as it stood when this refusal appeared: what the announcement says, once.
  const [first, setFirst] = useState({ error, wait: message?.wait ?? null });
  if (first.error !== error) setFirst({ error, wait: message?.wait ?? null });
  if (message === null) return null;
  return (
    <p className="text-sm text-danger wrap-anywhere">
      <span role="alert" dir="auto">
        <span id={`${id}-text`}>{message.text}</span>
        {first.error === error && first.wait !== null && <span className="sr-only"> {first.wait}</span>}
      </span>
      {message.wait !== null && (
        <>
          {' '}
          <span id={`${id}-wait`} aria-hidden className="tabular-nums">
            {message.wait}
          </span>
        </>
      )}
    </p>
  );
}

/**
 * A new password and its confirmation, checked by the policy as they are typed (A5). What is merely unfinished is not
 * called wrong until its field is left (see newPasswordCheck).
 */
export function NewPassword({ id, next, confirm, onNext, onConfirm, autoFocus = false }: {
  id: string;
  next: string;
  confirm: string;
  onNext: (value: string) => void;
  onConfirm: (value: string) => void;
  autoFocus?: boolean;
}) {
  const [left, setLeft] = useState({ next: false, confirm: false });
  const { hint, refused, mismatch } = newPasswordCheck(next, confirm, left);
  // Each message sits under its field and is always there, so that a change in it is announced.
  return (
    <>
      <div className="flex flex-col gap-1">
        <PasswordField
          id={`${id}-new`}
          label="New password"
          value={next}
          onChange={onNext}
          onBlur={() => setLeft((was) => (was.next ? was : { ...was, next: true }))}
          autoComplete="new-password"
          autoFocus={autoFocus}
          describedBy={`${id}-policy`}
          invalid={refused}
        />
        <p id={`${id}-policy`} aria-live="polite" className={`text-xs ${refused ? 'text-danger' : 'text-muted'}`}>
          {hint}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <PasswordField
          id={`${id}-again`}
          label="New password again"
          value={confirm}
          onChange={onConfirm}
          onBlur={() => setLeft((was) => (was.confirm ? was : { ...was, confirm: true }))}
          autoComplete="new-password"
          describedBy={`${id}-mismatch`}
          invalid={mismatch !== null}
        />
        <p id={`${id}-mismatch`} aria-live="polite" className="text-xs text-danger">
          {mismatch}
        </p>
      </div>
    </>
  );
}

/**
 * A form's frame: what it is for, its fields, why it was refused, and its buttons. `introId`: the intro's id, when it
 * is a warning that something is tied to.
 */
export function PasswordForm({ intro, introId, onSubmit, children }: {
  intro: string;
  introId?: string;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
}) {
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 rounded-lg border border-line bg-canvas/50 ps-4 pe-4 py-3">
      <p id={introId} className="text-sm">
        {intro}
      </p>
      {children}
    </form>
  );
}

/** A Settings password form's submit button, with a spinner while it runs, and Cancel. */
export function Buttons({ submit, pending, disabled, onCancel, describedBy }: {
  submit: string;
  pending: boolean;
  disabled: boolean;
  onCancel: () => void;
  /** What the submit button is tied to: a warning of what it does. */
  describedBy?: string;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={disabled || pending} aria-describedby={describedBy} className={solidButton}>
        {pending && <Spinner />}
        {submit}
      </button>
      <button type="button" onClick={onCancel} disabled={pending} className={outlineButton}>
        Cancel
      </button>
    </div>
  );
}

/**
 * A form that asks only for the current password: turning the lock off, or a new lock-after. `run` sends it, and
 * resolves once the status has been read again. `autoFocus`: the field takes the focus as the form opens (not when a
 * choice in the select opened it, which keeps the focus on the select). `introId`: the intro's id, when it is a
 * warning; the submit button is tied to it.
 */
export function CurrentPasswordForm({ id, intro, introId, submit, mutation, run, notice, onDone, onCancel, autoFocus = true }: {
  id: string;
  intro: string;
  introId?: string;
  submit: string;
  mutation: { error: unknown; isPending: boolean };
  run: (currentPassword: string) => Promise<void>;
  notice: string;
  onDone: (notice: string) => void;
  onCancel: () => void;
  autoFocus?: boolean;
}) {
  const [current, setCurrent] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const { now, waiting, describedBy, invalid } = useRefusal(mutation.error, `${id}-refusal`);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (current === '' || mutation.isPending || waiting) return;
    try {
      await run(current);
      onDone(notice);
    } catch (err) {
      retypeAfter(err, field); // shown below the field
    }
  };
  return (
    <PasswordForm intro={intro} introId={introId} onSubmit={send}>
      <PasswordField
        ref={field}
        id={`${id}-current`}
        label="Current password"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        autoFocus={autoFocus}
        describedBy={describedBy}
        invalid={invalid}
      />
      <Refusal id={`${id}-refusal`} error={mutation.error} now={now} />
      <Buttons
        submit={submit}
        pending={mutation.isPending}
        disabled={current === '' || waiting}
        onCancel={onCancel}
        describedBy={introId}
      />
    </PasswordForm>
  );
}
