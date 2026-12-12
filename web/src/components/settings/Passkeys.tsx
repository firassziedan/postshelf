import type { Ref } from 'react';
import { useAddPasskey, usePasskeys, useRemovePasskey } from '../../api/authHooks.ts';
import { atLocalhost, passkeysAtLocalhost, passkeysHere } from '../../lib/passkey.ts';
import { errorMessage } from '../../queryClient.ts';
import { FingerprintIcon, PlusIcon } from '../icons.tsx';
import { outlineButton } from '../importUi.tsx';
import { CurrentPasswordForm } from '../passwordUi.tsx';
import type { Done, Form } from './SecuritySection.tsx';

const label = 'w-36 shrink-0 text-sm text-muted';

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** A new passkey: the current password, then Touch ID. */
function AddPasskeyForm({ onDone, onCancel }: { onDone: Done; onCancel: () => void }) {
  const add = useAddPasskey();
  return (
    <CurrentPasswordForm
      id="passkey"
      intro="Enter your password, then use Touch ID when the browser asks. The passkey is saved in this browser's passkey store (iCloud Keychain or Chrome)."
      submit="Add passkey"
      mutation={add}
      run={async (current) => void (await add.mutateAsync(current))}
      notice="Passkey added. Next time, unlock with Touch ID."
      onDone={onDone}
      onCancel={onCancel}
    />
  );
}

/**
 * Passkeys: unlocking with Touch ID instead of the password. Added here with the password, at localhost only (a page at
 * 127.0.0.1 links there), listed with when each was last used, and removed one by one. Turning the lock off removes
 * them all.
 */
export function Passkeys({ form, open, close, onDone, addRef }: {
  form: Form;
  open: (form: Form) => void;
  close: () => void;
  onDone: Done;
  addRef: Ref<HTMLButtonElement>;
}) {
  const here = passkeysHere();
  const elsewhere = !here && passkeysAtLocalhost();
  const { data: passkeys = [] } = usePasskeys(true);
  const remove = useRemovePasskey();
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <span className={label}>Passkeys</span>
        {here ? (
          form !== 'passkey' && (
            <button ref={addRef} type="button" onClick={() => open('passkey')} className={outlineButton}>
              <PlusIcon />
              Add a passkey
            </button>
          )
        ) : elsewhere ? (
          <a href={atLocalhost(location.href)} className={outlineButton}>
            <FingerprintIcon />
            Open at localhost to add one
          </a>
        ) : (
          <span className="text-sm text-muted">This browser cannot use passkeys.</span>
        )}
      </div>
      <p className="text-xs text-muted">
        Unlock with Touch ID instead of typing the password. The password still works, and adding a passkey needs it.
        Passkeys work only at <span dir="ltr">http://localhost</span>, not at <span dir="ltr">127.0.0.1</span>.
      </p>
      {form === 'passkey' && <AddPasskeyForm onDone={onDone} onCancel={close} />}
      {passkeys.length > 0 && (
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-3 ps-3 pe-3 py-2">
              <FingerprintIcon className="size-5 text-accent" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium" dir="auto">
                  {passkey.name}
                </span>
                <span className="text-xs text-muted">
                  Added {dateOf(passkey.createdAt)}
                  {passkey.lastUsedAt !== null ? ` · last used ${dateOf(passkey.lastUsedAt)}` : ' · not used yet'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => remove.mutate(passkey.id)}
                disabled={remove.isPending}
                aria-label={`Remove passkey ${passkey.name}`}
                className={outlineButton}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {remove.error !== null && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(remove.error)}
        </p>
      )}
    </>
  );
}
