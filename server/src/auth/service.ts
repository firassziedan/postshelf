import type { Database } from 'node:sqlite';
import { DEFAULT_LOCK_AFTER, isLockAfter, LOCK_AFTER } from '../../../shared/auth.ts';
import type { AuthErrorCode, AuthStatus, LockAfter, PolicyCode } from '../../../shared/auth.ts';
import type {
  PasskeyAssertion,
  PasskeyInfo,
  PasskeyLoginOptions,
  PasskeyRegisterOptions,
  PasskeyRegistration,
} from '../../../shared/passkey.ts';
import { checkPasswordPolicy } from '../../../shared/passwordPolicy.ts';
import { withTransaction } from '../db/transaction.ts';
import type { Clock } from '../instagram/clock.ts';
import { hashPassword, needsRehash, verifyPassword } from './hash.ts';
import {
  addPasskey,
  checkAssertion,
  countPasskeys,
  createChallenges,
  deleteAllPasskeys,
  deletePasskey,
  listPasskeys,
  loginOptions,
  passkeysFull,
  registerOptions,
} from './passkeys.ts';
import {
  deleteAllSessions,
  deleteSession,
  hashToken,
  insertSession,
  isLiveSession,
  isTokenShape,
  newToken,
  pruneSessions,
  touchSession,
} from './sessions.ts';

// The password lock. It is on while `auth.passwordHash` holds a hash (A2): there is no other flag, so it cannot be on
// without a password. Every password check (login, change, turn off, lock-time change) goes through one throttle whose
// counter is kept in settings, so a restart does not reset it (A10), and they run one at a time.

const HASH_KEY = 'auth.passwordHash';
const LOCK_AFTER_KEY = 'auth.lockAfter';
const FAILURES_KEY = 'auth.failures';
const LAST_FAILURE_KEY = 'auth.lastFailureAt';

/** Checks run freely while fewer than this many have failed in a row; then each waits (A10). */
const FREE_FAILURES = 5;
/** The wait after the fifth failure; it doubles with each further one, up to `MAX_WAIT_MS`. */
const FIRST_WAIT_MS = 30_000;
const MAX_WAIT_MS = 15 * 60_000;

/** A new session for the browser that asked: the token for its cookie, and the lock-after it was made under. */
export type NewSession = { ok: true; token: string; lockAfter: LockAfter };
type Refused<C extends AuthErrorCode> = { ok: false; code: C };
/**
 * The throttle's wait: the password was not checked, and the attempt did not count. `retryAt` is when the wait ends
 * (epoch ms) and `retryAfterMs` how long that is from now, both on the service's own clock.
 */
export type TooManyAttempts = { ok: false; code: 'TOO_MANY_ATTEMPTS'; retryAt: number; retryAfterMs: number };
export type WeakPassword = { ok: false; code: 'WEAK_PASSWORD'; reason: PolicyCode; message: string };
/** Why a password check refused: the lock is off, the password is wrong, or the throttle says wait. */
export type CheckRefusal = Refused<'NOT_ENABLED'> | Refused<'BAD_PASSWORD'> | TooManyAttempts;

export type LoginResult = NewSession | CheckRefusal;
export type EnableResult = NewSession | Refused<'ALREADY_ENABLED'> | WeakPassword;
export type ChangePasswordResult = NewSession | CheckRefusal | WeakPassword;
export type SetLockAfterResult = NewSession | CheckRefusal | Refused<'INVALID_LOCK_AFTER'>;
export type DisableResult = { ok: true } | CheckRefusal;
export type PasskeyLoginOptionsResult = ({ ok: true } & PasskeyLoginOptions) | Refused<'NOT_ENABLED'> | Refused<'NO_PASSKEYS'>;
export type PasskeyLoginResult = NewSession | Refused<'NOT_ENABLED'> | Refused<'BAD_PASSKEY'>;
export type PasskeyRegisterOptionsResult =
  | ({ ok: true } & PasskeyRegisterOptions)
  | CheckRefusal
  | Refused<'TOO_MANY_PASSKEYS'>;
export type PasskeyRegisterResult =
  | { ok: true; passkey: PasskeyInfo }
  | Refused<'NOT_ENABLED'>
  | Refused<'BAD_PASSKEY'>
  | Refused<'TOO_MANY_PASSKEYS'>;

export type AuthService = {
  isEnabled(): boolean;
  /**
   * The lock's state for the browser holding `token`; the lock-after and FileVault's state only when it is unlocked
   * (A11a, A15). Never activity.
   */
  status(token: string | null): Promise<AuthStatus>;
  /** The session `token` opens, or null: malformed (refused before any read), unknown or dead. Never activity. */
  authenticate(token: string | null): { tokenHash: string } | null;
  /** Whether the session with this hash is still live (a dead one is deleted): the event streams' sweep (A13). */
  isLive(tokenHash: string): boolean;
  /** The person was active (A9): moves a live session's idle time, never its absolute limit. */
  touch(tokenHash: string): void;
  login(password: string): Promise<LoginResult>;
  /**
   * Turns the lock on, refused while it is on; the browser that asked gets a session. It announces `'all'`: event
   * streams opened while the lock was off have no session, so they end, and that browser's reconnects with its new one.
   */
  enable(newPassword: string): Promise<EnableResult>;
  /** Ends every session, removes every passkey, and gives the browser that asked a new session. */
  changePassword(current: string, next: string): Promise<ChangePasswordResult>;
  /** Ends every session and gives the browser that asked a new one, under the new option. */
  setLockAfter(current: string, lockAfter: LockAfter): Promise<SetLockAfterResult>;
  /** Turns the lock off: deletes the hash, every session and every passkey. */
  disable(current: string): Promise<DisableResult>;
  /** Whether the lock is on with a passkey to open it. */
  hasPasskeys(): boolean;
  listPasskeys(): PasskeyInfo[];
  /** A sign-in's challenge and the passkeys that may answer it. Public: it opens nothing by itself. */
  passkeyLoginOptions(): PasskeyLoginOptionsResult;
  /**
   * Opens the lock with a passkey: a new session, as the password's login gives. Not throttled, since a signature
   * cannot be guessed, and not refused by the password's wait either: Touch ID still opens the lock after wrong tries.
   */
  passkeyLogin(assertion: PasskeyAssertion): Promise<PasskeyLoginResult>;
  /** A new passkey's challenge, for the session `tokenHash`, once the current password is checked (throttled). */
  passkeyRegisterOptions(tokenHash: string, current: string): Promise<PasskeyRegisterOptionsResult>;
  /** Keeps a new passkey made for a challenge this same session asked for. */
  passkeyRegister(tokenHash: string, registration: PasskeyRegistration): Promise<PasskeyRegisterResult>;
  /** Deletes one passkey; whether there was one. */
  removePasskey(id: string): boolean;
  /** Lock now: deletes this session only. */
  logout(tokenHash: string): void;
  /**
   * Called after sessions end by logout (their hashes) or all at once (`'all'`: turning the lock on, change password,
   * lock-time change, turning the lock off), so open event streams can end with them (A13). Returns the function that
   * unsubscribes.
   */
  onSessionsEnded(fn: (ended: 'all' | string[]) => void): () => void;
  /** Deletes every dead session (at startup). */
  pruneExpired(): void;
};

type AuthDeps = {
  db: Database;
  clock: Pick<Clock, 'now'>;
  /** Whether FileVault is on (A15); left out, the status says nothing about it. */
  fileVault?: () => Promise<'on' | 'off' | 'unknown'>;
  /** The origins a passkey ceremony may come from (`passkeyOrigins`); none, and every passkey is refused. */
  passkeyOrigins?: readonly string[];
};

const read = (db: Database, key: string): string | null =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
const upsert = (db: Database, key: string, value: string): void => {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
};
/** A stored count or time; anything but a non-negative integer reads as 0. */
const readInt = (db: Database, key: string): number => {
  const value = Number(read(db, key) ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
};

/**
 * Turns the lock off without its password (`npm run password:reset`, A16): the hash, the throttle, every session and
 * every passkey go.
 * The lock-after option stays for the next time the lock is turned on.
 */
export function clearPasswordLock(db: Database): void {
  withTransaction(db, () => {
    db.prepare('DELETE FROM settings WHERE key IN (?, ?, ?)').run(HASH_KEY, FAILURES_KEY, LAST_FAILURE_KEY);
    deleteAllSessions(db);
    deleteAllPasskeys(db);
  });
}

const NOT_ENABLED = { ok: false, code: 'NOT_ENABLED' } as const;
const BAD_PASSKEY = { ok: false, code: 'BAD_PASSKEY' } as const;
const weak = (policy: { code: PolicyCode; message: string }): WeakPassword => ({
  ok: false,
  code: 'WEAK_PASSWORD',
  reason: policy.code,
  message: policy.message,
});

export function createAuthService({ db, clock, fileVault, passkeyOrigins = [] }: AuthDeps): AuthService {
  const listeners = new Set<(ended: 'all' | string[]) => void>();
  const challenges = createChallenges(clock);
  let queue: Promise<unknown> = Promise.resolve();

  const isEnabled = () => read(db, HASH_KEY) !== null;
  const lockAfter = (): LockAfter => {
    const stored = read(db, LOCK_AFTER_KEY);
    return isLockAfter(stored) ? stored : DEFAULT_LOCK_AFTER;
  };
  const idleMs = () => LOCK_AFTER[lockAfter()].idleMs;

  /**
   * Runs `fn` once everything queued before it has finished: password operations run one at a time, from the throttle's
   * read to its write, so parallel guesses cannot all slip past the counter.
   */
  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  function sessionsEnded(ended: 'all' | string[]): void {
    // A new passkey's challenge belongs to a session: none outlives every session ending.
    if (ended === 'all') challenges.clear();
    for (const fn of [...listeners]) {
      try {
        fn(ended);
      } catch (err) {
        console.error('Auth: a sessions-ended listener failed:', err);
      }
    }
  }

  /** A new session under the current lock-after. Its absolute limit is fixed now. */
  function issue(): NewSession {
    const token = newToken();
    const option = lockAfter();
    insertSession(db, hashToken(token), clock.now(), LOCK_AFTER[option].absoluteMs);
    return { ok: true, token, lockAfter: option };
  }

  /**
   * The throttled password check (A10), run inside `serialized`. During a wait it answers without checking and without
   * counting; otherwise a wrong password counts a failure and a right one sets the counter back to 0. On success it
   * returns the stored hash.
   */
  async function check(password: string): Promise<{ ok: true; phc: string } | CheckRefusal> {
    const phc = read(db, HASH_KEY);
    if (phc === null) return NOT_ENABLED;
    const failures = readInt(db, FAILURES_KEY);
    if (failures >= FREE_FAILURES) {
      const waitMs = Math.min(MAX_WAIT_MS, FIRST_WAIT_MS * 2 ** (failures - FREE_FAILURES));
      const now = clock.now();
      let lastFailureAt = readInt(db, LAST_FAILURE_KEY);
      // A failure after now means the clock went back since. The wait then counts from now, so it never passes 15
      // minutes. It must be stored: `min(lastFailureAt, now) + waitMs` alone stays ahead of every now, and never ends.
      if (lastFailureAt > now) {
        upsert(db, LAST_FAILURE_KEY, String(now));
        lastFailureAt = now;
      }
      const retryAt = lastFailureAt + waitMs;
      if (now < retryAt) return { ok: false, code: 'TOO_MANY_ATTEMPTS', retryAt, retryAfterMs: retryAt - now };
    }
    if (!(await verifyPassword(password, phc))) {
      withTransaction(db, () => {
        upsert(db, FAILURES_KEY, String(failures + 1));
        upsert(db, LAST_FAILURE_KEY, String(clock.now()));
      });
      return { ok: false, code: 'BAD_PASSWORD' };
    }
    db.prepare('DELETE FROM settings WHERE key IN (?, ?)').run(FAILURES_KEY, LAST_FAILURE_KEY);
    return { ok: true, phc };
  }

  const isLive = (tokenHash: string) => isLiveSession(db, tokenHash, clock.now(), idleMs());

  function authenticate(token: string | null): { tokenHash: string } | null {
    if (!isTokenShape(token)) return null;
    const tokenHash = hashToken(token);
    return isLive(tokenHash) ? { tokenHash } : null;
  }

  return {
    isEnabled,
    isLive,

    async status(token) {
      const enabled = isEnabled();
      const unlocked = !enabled || authenticate(token) !== null;
      if (!unlocked) return { enabled, unlocked };
      const status: AuthStatus = { enabled, unlocked, lockAfter: lockAfter() };
      if (fileVault) status.fileVault = await fileVault().catch(() => 'unknown' as const);
      return status;
    },

    authenticate,

    touch(tokenHash) {
      touchSession(db, tokenHash, clock.now(), idleMs());
    },

    login: (password) =>
      serialized<LoginResult>(async () => {
        const checked = await check(password);
        if (!checked.ok) return checked;
        // The password is at hand only now: a hash made with older parameters is replaced (A3).
        if (needsRehash(checked.phc)) upsert(db, HASH_KEY, await hashPassword(password));
        return issue();
      }),

    enable: (newPassword) =>
      serialized<EnableResult>(async () => {
        if (isEnabled()) return { ok: false, code: 'ALREADY_ENABLED' };
        const policy = checkPasswordPolicy(newPassword);
        if (!policy.ok) return weak(policy);
        const phc = await hashPassword(newPassword);
        const session = withTransaction(db, () => {
          // Turning the lock off already deleted every session; none may come back to life with the new password.
          deleteAllSessions(db);
          upsert(db, HASH_KEY, phc);
          return issue();
        });
        sessionsEnded('all');
        return session;
      }),

    changePassword: (current, next) =>
      serialized<ChangePasswordResult>(async () => {
        if (!isEnabled()) return NOT_ENABLED;
        // A weak new password is refused before the current one is checked, so it costs no attempt.
        const policy = checkPasswordPolicy(next);
        if (!policy.ok) return weak(policy);
        const checked = await check(current);
        if (!checked.ok) return checked;
        const phc = await hashPassword(next);
        const session = withTransaction(db, () => {
          upsert(db, HASH_KEY, phc);
          deleteAllSessions(db);
          // A new password shuts everyone else out: a passkey added by someone who knew the old one goes too.
          deleteAllPasskeys(db);
          return issue();
        });
        sessionsEnded('all');
        return session;
      }),

    setLockAfter: (current, option) =>
      serialized<SetLockAfterResult>(async () => {
        if (!isEnabled()) return NOT_ENABLED;
        if (!isLockAfter(option)) return { ok: false, code: 'INVALID_LOCK_AFTER' };
        const checked = await check(current);
        if (!checked.ok) return checked;
        const session = withTransaction(db, () => {
          upsert(db, LOCK_AFTER_KEY, option);
          deleteAllSessions(db);
          return issue();
        });
        sessionsEnded('all');
        return session;
      }),

    disable: (current) =>
      serialized<DisableResult>(async () => {
        const checked = await check(current);
        if (!checked.ok) return checked;
        withTransaction(db, () => {
          db.prepare('DELETE FROM settings WHERE key = ?').run(HASH_KEY);
          deleteAllSessions(db);
          deleteAllPasskeys(db);
        });
        sessionsEnded('all');
        return { ok: true };
      }),

    hasPasskeys: () => isEnabled() && countPasskeys(db) > 0,

    listPasskeys: () => listPasskeys(db),

    passkeyLoginOptions() {
      if (!isEnabled()) return NOT_ENABLED;
      if (countPasskeys(db) === 0) return { ok: false, code: 'NO_PASSKEYS' };
      return { ok: true, ...loginOptions(db, challenges) };
    },

    passkeyLogin: (assertion) =>
      serialized<PasskeyLoginResult>(async () => {
        const challenge = challenges.take(assertion.clientDataJSON, 'login');
        if (!isEnabled()) return NOT_ENABLED;
        if (challenge === null) return BAD_PASSKEY;
        if (!checkAssertion(db, assertion, challenge.value, passkeyOrigins, clock.now())) return BAD_PASSKEY;
        return issue();
      }),

    passkeyRegisterOptions: (tokenHash, current) =>
      serialized<PasskeyRegisterOptionsResult>(async () => {
        if (!isEnabled()) return NOT_ENABLED;
        if (passkeysFull(db)) return { ok: false, code: 'TOO_MANY_PASSKEYS' };
        const checked = await check(current);
        if (!checked.ok) return checked;
        return { ok: true, ...registerOptions(db, challenges, tokenHash) };
      }),

    passkeyRegister: (tokenHash, registration) =>
      serialized<PasskeyRegisterResult>(async () => {
        const challenge = challenges.take(registration.clientDataJSON, 'register');
        if (!isEnabled()) return NOT_ENABLED;
        if (challenge === null || challenge.kind !== 'register' || challenge.tokenHash !== tokenHash) return BAD_PASSKEY;
        if (passkeysFull(db)) return { ok: false, code: 'TOO_MANY_PASSKEYS' };
        const passkey = addPasskey(db, registration, challenge.value, passkeyOrigins, clock.now());
        return passkey === null ? BAD_PASSKEY : { ok: true, passkey };
      }),

    removePasskey: (id) => deletePasskey(db, id),

    logout(tokenHash) {
      deleteSession(db, tokenHash);
      sessionsEnded([tokenHash]);
    },

    onSessionsEnded(fn) {
      const entry = (ended: 'all' | string[]) => fn(ended);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },

    pruneExpired() {
      pruneSessions(db, clock.now(), idleMs());
    },
  };
}
