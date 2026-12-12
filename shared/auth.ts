// The password lock's shared vocabulary: the server enforces it, the web app shows it.

/** How long a session lives (A7): the idle limit, the absolute limit, and whether its cookie outlives the browser. */
export type LockAfter = '30m' | '8h' | '30d';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const LOCK_AFTER: Record<LockAfter, { idleMs: number; absoluteMs: number; persistent: boolean; label: string }> = {
  '30m': {
    idleMs: 30 * MINUTE,
    absoluteMs: 12 * HOUR,
    persistent: false,
    label: '30 minutes idle',
  },
  '8h': {
    idleMs: 8 * HOUR,
    absoluteMs: 12 * HOUR,
    persistent: false,
    label: '8 hours idle',
  },
  '30d': {
    idleMs: 30 * DAY,
    absoluteMs: 30 * DAY,
    persistent: true,
    label: '30 days on this browser',
  },
};

export const DEFAULT_LOCK_AFTER: LockAfter = '30m';

export const isLockAfter = (value: unknown): value is LockAfter =>
  typeof value === 'string' && Object.hasOwn(LOCK_AFTER, value);

/**
 * `GET /api/auth/status`. The lock is on when a password is set; `unlocked` is true when it is off or this browser has
 * a live session. `lockAfter` and `fileVault` are there only for an unlocked browser (A11a, A15), and so is
 * `phoneAccess`, which says that phone access over Wi-Fi is on (`IGD_LAN=1`, L12).
 */
export type AuthStatus = {
  enabled: boolean;
  unlocked: boolean;
  lockAfter?: LockAfter;
  fileVault?: 'on' | 'off' | 'unknown';
  phoneAccess?: true;
  /** The lock is on and has a passkey: said only to a browser on this computer, where one can be used (shared/passkey.ts). */
  passkeys?: true;
};

/** Why the policy refused a new password (A5), in the order it checks. */
export type PolicyCode = 'TOO_SHORT' | 'TOO_LONG' | 'TOO_REPETITIVE' | 'TOO_COMMON';

/**
 * The lock's error codes: `LOCKED` (no live session), `BAD_PASSWORD`, `TOO_MANY_ATTEMPTS` (the throttle's wait, with a
 * `retryAt`), `WEAK_PASSWORD` (with a `PolicyCode`), `ALREADY_ENABLED`, `NOT_ENABLED` and `INVALID_LOCK_AFTER`; and the passkeys'
 * `NO_PASSKEYS`, `BAD_PASSKEY` (a sign-in or a new passkey refused) and `TOO_MANY_PASSKEYS`.
 */
export type AuthErrorCode =
  | 'LOCKED'
  | 'BAD_PASSWORD'
  | 'TOO_MANY_ATTEMPTS'
  | 'WEAK_PASSWORD'
  | 'ALREADY_ENABLED'
  | 'NOT_ENABLED'
  | 'INVALID_LOCK_AFTER'
  | 'NO_PASSKEYS'
  | 'BAD_PASSKEY'
  | 'TOO_MANY_PASSKEYS';
