import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AuthStatus, LockAfter } from '../../../../shared/auth.ts';
import { MAX_PASSKEY_NAME } from '../../../../shared/passkey.ts';
import type { PasskeyAssertion, PasskeyRegistration } from '../../../../shared/passkey.ts';
import type {
  AuthService,
  ChangePasswordResult,
  DisableResult,
  EnableResult,
  LoginResult,
  NewSession,
  PasskeyLoginOptionsResult,
  PasskeyLoginResult,
  PasskeyRegisterOptionsResult,
  PasskeyRegisterResult,
  SetLockAfterResult,
} from '../../auth/service.ts';
import { CLEARED_COOKIE, sessionCookie, sessionToken } from '../authGuard.ts';
import type { ApiError } from '../errors.ts';
import { fromThisMac, onlyFromThisMac } from '../security.ts';

/**
 * Sent when the lock is turned on, at login and at logout: the browser drops its cache, thumbnails cached for good
 * before the lock existed included (A12, A12a). A login that is refused (wrong password, too many tries) does not send
 * it, and neither do a new password and a new lock-after (A12b): every browser with a session cleared its cache when it
 * logged in or turned the lock on, and Chrome holds such an answer, and its new cookie, while it clears it again. A
 * browser also asks for it on its own, the first time it sees the lock on (forget, A12d).
 */
const CLEAR_CACHE = '"cache"';

const password = { type: 'string', maxLength: 1024 };
const body = (properties: object) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const LOGIN = body({ password });
const ENABLE = body({ newPassword: password });
const CHANGE = body({ currentPassword: password, newPassword: password });
const DISABLE = body({ currentPassword: password });
// Any short string: an unknown option is the service's INVALID_LOCK_AFTER, refused before the password is checked.
const LOCK_AFTER_BODY = body({ currentPassword: password, lockAfter: { type: 'string', maxLength: 16 } });
/** Every body here is a password or two. */
const SMALL = { bodyLimit: 4096 };

// A passkey's values, as base64url: a credential ID is at most 1023 bytes (WebAuthn §5.8.3), client data and
// authenticator data a few hundred, a key (RSA at most) and a signature well under 2 KiB.
const b64url = (maxLength: number) => ({ type: 'string', maxLength, pattern: '^[A-Za-z0-9_-]*$' });
const credentialId = b64url(1366);
const ASSERTION = body({
  id: credentialId,
  clientDataJSON: b64url(4096),
  authenticatorData: b64url(4096),
  signature: b64url(2048),
});
const REGISTRATION = body({
  name: { type: 'string', maxLength: MAX_PASSKEY_NAME },
  id: credentialId,
  clientDataJSON: b64url(4096),
  authenticatorData: b64url(4096),
  publicKey: b64url(2048),
  publicKeyAlgorithm: { type: 'integer' },
  transports: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 32 } },
});
const REGISTER_OPTIONS = body({ currentPassword: password });
/** A passkey ceremony's bodies are a few base64url values. */
const PASSKEY_SIZE = { bodyLimit: 16384 };

/**
 * The routes that take a password answer this computer only (L4): one from the network is refused before its body is read,
 * so no password crosses the network and no try counts toward the wait (A10).
 */
const ON_THIS_MAC = {
  onRequest: onlyFromThisMac({
    error: 'The password lock can be used only on the computer this dashboard runs on.',
    code: 'ONLY_ON_THIS_MAC',
  }),
};

type Refusal = Extract<
  | LoginResult
  | EnableResult
  | ChangePasswordResult
  | SetLockAfterResult
  | DisableResult
  | PasskeyLoginOptionsResult
  | PasskeyLoginResult
  | PasskeyRegisterOptionsResult
  | PasskeyRegisterResult,
  { ok: false }
>;

const REFUSALS: Record<Exclude<Refusal['code'], 'WEAK_PASSWORD'>, { status: number; error: string }> = {
  // 401 but not LOCKED: a wrong password does not lock the page that asked.
  BAD_PASSWORD: { status: 401, error: "That password isn't right." },
  TOO_MANY_ATTEMPTS: { status: 429, error: 'Too many wrong tries. Try again later.' },
  NOT_ENABLED: { status: 409, error: 'The password lock is off.' },
  ALREADY_ENABLED: { status: 409, error: 'The password lock is already on.' },
  INVALID_LOCK_AFTER: { status: 400, error: 'Lock after must be 30m, 8h or 30d.' },
  NO_PASSKEYS: { status: 409, error: 'No passkey has been added yet.' },
  // 401 but not LOCKED, as a wrong password.
  BAD_PASSKEY: { status: 401, error: "That passkey didn't work. Try again, or use the password." },
  TOO_MANY_PASSKEYS: { status: 409, error: 'There are already 20 passkeys. Remove one first.' },
};

/** The answer to a refused password operation, as `{ error, code }` plus what the code carries. */
function refuse(reply: FastifyReply, refusal: Refusal): FastifyReply {
  if (refusal.code === 'WEAK_PASSWORD')
    return reply.code(400).send({ error: refusal.message, code: refusal.code, reason: refusal.reason });
  const { status, error } = REFUSALS[refusal.code];
  if (refusal.code !== 'TOO_MANY_ATTEMPTS') return reply.code(status).send({ error, code: refusal.code } satisfies ApiError);
  // Whole seconds, rounded up: a retry at that time is no longer refused.
  reply.header('retry-after', String(Math.ceil(refusal.retryAfterMs / 1000)));
  return reply.code(status).send({ error, code: refusal.code, retryAt: refusal.retryAt });
}

/** 204 with the new session's cookie; `clearCache` for turning the lock on and login (A12, A12a, A12b). */
function issued(reply: FastifyReply, session: NewSession, clearCache: boolean): FastifyReply {
  reply.code(204).header('set-cookie', sessionCookie(session.token, session.lockAfter));
  if (clearCache) reply.header('clear-site-data', CLEAR_CACHE);
  return reply.send();
}

/**
 * The password lock: its status, login and forget (public), and behind the guard logout ("Lock now"), the activity
 * ping, and turning the lock on and off, a new password and a new lock-after. Login and the four changes answer this
 * Mac only. `phoneAccess`: phone access over Wi-Fi is on (`config.lan`), which the status says (L12).
 */
export function authRoutes(app: FastifyInstance, { auth, phoneAccess }: { auth: AuthService; phoneAccess: boolean }): void {
  // What the lock screen asks first. It answers for this browser at this moment: no cache may keep it. A session counts
  // only from this computer, as for the guard (L13). Phone access is said where the lock's settings are (A11a): to a browser
  // that is unlocked, or while the lock is off.
  // That the lock has a passkey is said only to this computer, the one place a passkey can open it.
  app.get('/api/auth/status', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const status: AuthStatus = await auth.status(sessionToken(req));
    if (phoneAccess && status.unlocked) status.phoneAccess = true;
    if (fromThisMac(req) && auth.hasPasskeys()) status.passkeys = true;
    return status;
  });

  app.post<{ Body: { password: string } }>('/api/auth/login', { schema: { body: LOGIN }, ...SMALL, ...ON_THIS_MAC }, async (req, reply) => {
    const result = await auth.login(req.body.password);
    return result.ok ? issued(reply, result, true) : refuse(reply, result);
  });

  // A browser that sees the lock on for the first time drops what it stored for good while the lock was off (A12d):
  // thumbnails at addresses a script on its lock screen could guess, and read from the cache with no request. Public,
  // so a locked-out browser may ask, but a write: the Host, CSRF and Origin checks keep other websites from asking. It
  // reads and changes nothing here, and answers the same with the lock off.
  app.post('/api/auth/forget', SMALL, async (_req, reply) =>
    reply.code(204).headers({ 'cache-control': 'no-store', 'clear-site-data': CLEAR_CACHE }).send(),
  );

  app.post('/api/auth/logout', SMALL, async (req, reply) => {
    if (req.authSession !== null) auth.logout(req.authSession.tokenHash);
    return reply.code(204).headers({ 'set-cookie': CLEARED_COOKIE, 'clear-site-data': CLEAR_CACHE }).send();
  });

  // The person is here (A9): the only request besides login that moves the session's idle time.
  app.post('/api/auth/activity', SMALL, async (req, reply) => {
    if (req.authSession !== null) auth.touch(req.authSession.tokenHash);
    return reply.code(204).send();
  });

  app.post<{ Body: { newPassword: string } }>('/api/auth/enable', { schema: { body: ENABLE }, ...SMALL, ...ON_THIS_MAC }, async (req, reply) => {
    const result = await auth.enable(req.body.newPassword);
    return result.ok ? issued(reply, result, true) : refuse(reply, result);
  });

  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    '/api/auth/change',
    { schema: { body: CHANGE }, ...SMALL, ...ON_THIS_MAC },
    async (req, reply) => {
      const result = await auth.changePassword(req.body.currentPassword, req.body.newPassword);
      return result.ok ? issued(reply, result, false) : refuse(reply, result);
    },
  );

  app.put<{ Body: { currentPassword: string; lockAfter: string } }>(
    '/api/auth/lock-after',
    { schema: { body: LOCK_AFTER_BODY }, ...SMALL, ...ON_THIS_MAC },
    async (req, reply) => {
      const result = await auth.setLockAfter(req.body.currentPassword, req.body.lockAfter as LockAfter);
      return result.ok ? issued(reply, result, false) : refuse(reply, result);
    },
  );

  // Passkeys (shared/passkey.ts). A sign-in's two steps are public, as the password's login is; adding, listing and
  // removing passkeys sit behind the guard. All answer this computer only, as everything that opens the lock does.
  app.post('/api/auth/passkey/login/options', { ...SMALL, ...ON_THIS_MAC }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const result = auth.passkeyLoginOptions();
    if (!result.ok) return refuse(reply, result);
    const { ok: _ok, ...options } = result;
    return options;
  });

  app.post<{ Body: PasskeyAssertion }>(
    '/api/auth/passkey/login',
    { schema: { body: ASSERTION }, ...PASSKEY_SIZE, ...ON_THIS_MAC },
    async (req, reply) => {
      const result = await auth.passkeyLogin(req.body);
      return result.ok ? issued(reply, result, true) : refuse(reply, result);
    },
  );

  app.get('/api/auth/passkeys', ON_THIS_MAC, async () => ({ passkeys: auth.listPasskeys() }));

  app.post<{ Body: { currentPassword: string } }>(
    '/api/auth/passkey/register/options',
    { schema: { body: REGISTER_OPTIONS }, ...SMALL, ...ON_THIS_MAC },
    async (req, reply) => {
      if (req.authSession === null) return refuse(reply, { ok: false, code: 'NOT_ENABLED' });
      const result = await auth.passkeyRegisterOptions(req.authSession.tokenHash, req.body.currentPassword);
      if (!result.ok) return refuse(reply, result);
      const { ok: _ok, ...options } = result;
      return options;
    },
  );

  app.post<{ Body: PasskeyRegistration }>(
    '/api/auth/passkey/register',
    { schema: { body: REGISTRATION }, ...PASSKEY_SIZE, ...ON_THIS_MAC },
    async (req, reply) => {
      if (req.authSession === null) return refuse(reply, { ok: false, code: 'NOT_ENABLED' });
      const result = await auth.passkeyRegister(req.authSession.tokenHash, req.body);
      return result.ok ? reply.code(201).send(result.passkey) : refuse(reply, result);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/auth/passkeys/:id', ON_THIS_MAC, async (req, reply) =>
    auth.removePasskey(req.params.id)
      ? reply.code(204).send()
      : reply.code(404).send({ error: 'No such passkey.', code: 'NOT_FOUND' } satisfies ApiError),
  );

  app.post<{ Body: { currentPassword: string } }>('/api/auth/disable', { schema: { body: DISABLE }, ...SMALL, ...ON_THIS_MAC }, async (req, reply) => {
    const result = await auth.disable(req.body.currentPassword);
    return result.ok ? reply.code(204).header('set-cookie', CLEARED_COOKIE).send() : refuse(reply, result);
  });
}
