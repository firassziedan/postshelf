import { useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { errorMessage } from '../queryClient.ts';

export const inputClass =
  'min-w-0 flex-1 rounded-md border border-line bg-canvas ps-2 pe-2 py-1 text-sm text-fg placeholder:text-muted';

type NameFormProps = {
  initialName?: string;
  /** Also the input's accessible name. */
  placeholder: string;
  submitLabel?: string;
  /** Shown before the name field in the same row (an emoji field). */
  leading?: ReactNode;
  /** Shown under the row (the color swatches). */
  below?: ReactNode;
  /** Saves; a rejection's message is shown under the field and the form stays open. */
  onSubmit: (name: string) => Promise<unknown>;
  onCancel: () => void;
};

/** Cancel and Add: small beside a mouse, 44 px tall on a touch screen (M4). */
const actionClass = 'rounded-md py-1 text-xs pointer-coarse:min-h-11 pointer-coarse:px-3 pointer-coarse:text-sm';

/** A small form for naming a new or existing label or folder. Enter saves, Escape cancels. */
export function NameForm({
  initialName = '',
  placeholder,
  submitLabel = 'Add',
  leading,
  below,
  onSubmit,
  onCancel,
}: NameFormProps) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const trimmed = name.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || pending) return;
    setPending(true);
    setError(undefined);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(errorMessage(err));
      setPending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Only this form closes, not the popover or post popup it sits in.
    e.stopPropagation();
    onCancel();
  };

  return (
    <form onSubmit={submit} onKeyDown={onKeyDown} className="flex flex-col gap-2 p-1.5">
      <div className="flex items-center gap-1.5">
        {leading}
        <input
          autoFocus
          dir="auto"
          value={name}
          maxLength={60}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      {below}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" onClick={onCancel} className={`${actionClass} px-2 text-muted hover:bg-raised hover:text-fg`}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={!trimmed || pending}
          className={`${actionClass} bg-accent px-2.5 font-medium text-on-accent disabled:opacity-40`}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
