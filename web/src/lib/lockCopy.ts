import type { AuthStatus } from '../../../shared/auth.ts';
import { checkPasswordPolicy, normalizePassword } from '../../../shared/passwordPolicy.ts';
import { ApiError } from '../api/client.ts';
import { errorMessage } from '../queryClient.ts';

// What the lock screen and the Settings password forms say.

const SECOND_MS = 1000;

/** The time left until `retryAtMs`, as minutes and seconds (`1:05`), rounded up so it reads `0:00` only once over. */
export function tryAgainIn(retryAtMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.ceil((retryAtMs - nowMs) / SECOND_MS));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** When the wait after too many wrong passwords ends, if `error` is that refusal and says so. */
export function retryAtOf(error: unknown): number | null {
  return error instanceof ApiError && error.code === 'TOO_MANY_ATTEMPTS' && error.retryAt !== undefined ? error.retryAt : null;
}

/**
 * What to say about a refused password request: a wrong password, the wait after too many (counting down, and
 * nothing once it is over), or the server's own words for anything else. `wait` is the countdown, apart so that a
 * screen reader hears the refusal once and not every second; on screen the two read as one line.
 */
export function refusalMessage(error: unknown, nowMs: number): { text: string; wait: string | null } | null {
  if (error === null || error === undefined) return null;
  if (error instanceof ApiError && error.code === 'BAD_PASSWORD') return { text: "That password isn't right.", wait: null };
  const retryAt = retryAtOf(error);
  if (retryAt !== null)
    return retryAt > nowMs ? { text: 'Too many wrong tries.', wait: `Try again in ${tryAgainIn(retryAt, nowMs)}.` } : null;
  return { text: errorMessage(error), wait: null };
}

/**
 * How a password field is tied to its form's refusal (see Refusal, whose parts carry these ids): described by what is
 * said, while something is, and marked invalid only while that refuses the password itself (a wrong one, or the wait
 * after too many). Once the wait is over nothing is said, so the field points at nothing and is no longer marked.
 */
export function refusalTies(error: unknown, nowMs: number, id: string): { describedBy?: string; invalid: boolean } {
  const message = refusalMessage(error, nowMs);
  if (message === null) return { invalid: false };
  const refusesPassword = error instanceof ApiError && (error.code === 'BAD_PASSWORD' || error.code === 'TOO_MANY_ATTEMPTS');
  return { describedBy: message.wait === null ? `${id}-text` : `${id}-text ${id}-wait`, invalid: refusesPassword };
}

/** What the new password field says before anything is typed, and while what is typed is still too short. */
export const NEW_PASSWORD_HINT = 'Use at least 15 characters. A short phrase is easiest to remember.';

/** What a new password field says, and whether that is a refusal (shown in red, the field marked invalid). */
export type NewPasswordCheck = { ok: boolean; hint: string | null; refused: boolean; mismatch: string | null };

/**
 * A new password as it is typed (A5, the same check the server makes): what to say under it, and whether the
 * confirmation matches. Nothing unfinished is called wrong while it is being typed: too short stays the neutral hint
 * until the field has been left (`left.next`), and a mismatch shows once the confirmation is as long as the new
 * password, or its field has been left (`left.confirm`). The other refusals show at once. The two passwords are
 * compared after NFKC, as the server compares them (A4).
 */
export function newPasswordCheck(next: string, confirm: string, left = { next: true, confirm: true }): NewPasswordCheck {
  const checked = checkPasswordPolicy(next);
  let hint: string | null = null;
  let refused = false;
  if (next === '') hint = NEW_PASSWORD_HINT;
  else if (!checked.ok) {
    hint = checked.message;
    refused = checked.code !== 'TOO_SHORT' || left.next;
  }
  const [a, b] = [normalizePassword(next), normalizePassword(confirm)];
  const same = a === b;
  const finished = left.confirm || [...b].length >= [...a].length;
  const mismatch = confirm === '' || same || !finished ? null : "The passwords don't match.";
  return { ok: next !== '' && checked.ok && confirm !== '' && same, hint, refused, mismatch };
}

/** Whether the disk is encrypted, and what to do when it is not (A15). */
export function fileVaultLine(state: AuthStatus['fileVault']): string {
  if (state === 'on') return 'Disk encryption (FileVault): On';
  if (state === 'off')
    return "Disk encryption (FileVault): Off. Turn it on in System Settings → Privacy & Security → FileVault; until then anyone with this computer's disk can read your library.";
  return 'Disk encryption (FileVault): Unknown';
}

/**
 * What turning the lock on does to the notes this browser keeps because their save failed: it deletes them, since on
 * disk anyone at this browser could read them while the dashboard is locked (noteSessions.ts). Null when there are
 * none.
 */
export function unsavedNotesOnLock(count: number): string | null {
  if (count <= 0) return null;
  const one = count === 1;
  return `${one ? 'A note' : `${count} notes`} that couldn't be saved ${one ? 'is' : 'are'} kept in this browser, where anyone at it can read ${one ? 'it' : 'them'}. Turning the lock on deletes ${one ? 'it' : 'them'}.`;
}

/**
 * What a browser says as its app opens, when the lock deleted the notes it kept because their save failed and it was
 * not the browser that turned the lock on (A14b).
 */
export function notesDeletedByLock(count: number): string {
  return count === 1
    ? '1 unsaved note kept in this browser was deleted when the password lock turned on.'
    : `${count} unsaved notes kept in this browser were deleted when the password lock turned on.`;
}

/** What the lock does to a note whose save fails while it is on (noteSessions.ts). */
export const UNSAVED_NOTES_WHILE_LOCKED =
  "While the lock is on, a note that couldn't be saved is kept only until this page is closed or locks, never on disk.";
