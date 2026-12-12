import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LOCK_AFTER } from '../../../shared/auth.ts';
import type { LockAfter } from '../../../shared/auth.ts';
import type { AuthService } from '../auth/service.ts';
import { isTokenShape } from '../auth/sessions.ts';
import type { ApiError } from './errors.ts';
import { fromThisMac, isApiPath, mayStore, routedTo } from './security.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** The live session the guard let this request in with; null while the lock is off, and on a public route. */
    authSession: { tokenHash: string } | null;
  }
}

// ---- The session cookie (A8) ----
// Its name and attributes live here only: should a browser refuse `__Host-` and `Secure` on http://127.0.0.1, the
// fallback (`igd_session` without Secure) is a change to these two constants.

export const SESSION_COOKIE = '__Host-igd_session';
const COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; SameSite=Strict; Secure';

/** The Set-Cookie of a new session: it ends with the browser, or for `'30d'` lasts as long as the session (A7). */
export function sessionCookie(token: string, lockAfter: LockAfter): string {
  const { persistent, absoluteMs } = LOCK_AFTER[lockAfter];
  const cookie = `${SESSION_COOKIE}=${token}; ${COOKIE_ATTRIBUTES}`;
  return persistent ? `${cookie}; Max-Age=${absoluteMs / 1000}` : cookie;
}

/** The Set-Cookie that makes the browser drop its session cookie. */
export const CLEARED_COOKIE = `${SESSION_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;

/**
 * The session token a `cookie` header carries: the first cookie named exactly SESSION_COOKIE, and only when it has a
 * token's shape (43 base64url characters), so that a malformed one is refused before any database read.
 */
export function readSessionCookie(header: string | undefined): string | null {
  for (const pair of (header ?? '').split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1 || pair.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const token = pair.slice(eq + 1).trim();
    return isTokenShape(token) ? token : null;
  }
  return null;
}

/**
 * The session token a request carries, which counts only from this computer (`fromThisMac`, L13): a token copied from this
 * Mac's browser opens nothing from the network, nor through a proxy for another device. A browser there cannot hold
 * the `Secure` cookie anyway (plain http), and cannot get one (no login from there, L4).
 */
export const sessionToken = (req: FastifyRequest): string | null =>
  fromThisMac(req) ? readSessionCookie(req.headers.cookie) : null;

// ---- The guard (A11) and the no-store default (A12) ----

/**
 * The API routes open while the lock is on, as `<method> <route pattern Fastify matched>`: never by the raw URL, and
 * never by the pattern alone, so that a route added later on one of these paths with another method is private.
 */
const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/health',
  'HEAD /api/health',
  'GET /api/auth/status',
  'HEAD /api/auth/status',
  'POST /api/auth/login',
  'POST /api/auth/forget', // a browser locked out drops what it stored while the lock was off (A12d)
  'POST /api/auth/passkey/login/options', // a passkey opens the lock as the password does
  'POST /api/auth/passkey/login',
  'GET /api/bridge', // the WebSocket
  'GET /api/bridge/check',
  'HEAD /api/bridge/check',
]);

const LOCKED: ApiError = { error: 'The dashboard is locked.', code: 'LOCKED' };

/**
 * The path as the router reads it: an absolute-form request line's scheme and host dropped (`GET http://host/api/x`),
 * the query (or a fragment) cut off where the router cuts it, then percent-escapes decoded. The query is never
 * decoded: a bad escape there (`/%61pi/nope?x=%ZZ`) must not leave the path undecoded. A bad escape in the path itself
 * never gets here, as Fastify answers it with its own 400, the same for every path; it is left as it is all the same.
 */
function routerPath(url: string): string {
  const path = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').replace(/[?#].*$/s, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * Whether a request is for the API: by its URL or the route Fastify matched (`routedTo`: `/%61pi/posts` is served by
 * `/api/posts`), or by its path as the router reads it, so that an unmatched `/%61pi/nope` is refused like `/api/nope`
 * and a locked server does not tell which routes exist.
 */
const isApiRequest = (req: FastifyRequest): boolean => routedTo(req, isApiPath) || isApiPath(routerPath(req.url));

/**
 * The password lock's guard, deny by default. It runs after `registerSecurity`'s hook, so the Host, cross-site, CSRF
 * and Origin checks still come first. While the lock is on, every API request needs a live session cookie sent from
 * this computer (`sessionToken`: from the network one counts as none, L13), unless its method and matched route are one of
 * PUBLIC_ROUTES: an unmatched `/api` path, an OPTIONS, a HEAD without a route of its own and a trailing slash all count
 * as private. The refusal is `401 LOCKED`, never cached. The app shell and its icons are not API paths: they stay
 * public, because they hold no library data and the lock screen needs them. The bridge keeps its own pairing-code
 * guard, so PostShelf Bridge goes on syncing while the dashboard is locked.
 *
 * While the lock is on, an API answer that says nothing about caching is also marked `no-store` (A12), and so is one
 * to a browser whose page is not at a loopback name (`mayStore`: on another device, or at this computer's own `.local` name)
 * whatever the lock: over plain http it ignores the Clear-Site-Data that makes a browser forget what it stored once the
 * lock goes on (A12d). Otherwise, while the lock is off, the guard changes nothing at all. A lock state that cannot be
 * read (the database fails) refuses the request with the error handler's 500, and marks the answer `no-store`: the guard
 * fails closed, and its `onSend` never throws (an error there would bypass the error handler and show the raw error).
 */
export function registerAuthGuard(app: FastifyInstance, auth: AuthService): void {
  app.decorateRequest('authSession', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!isApiRequest(req)) return;
    const route = req.routeOptions.url;
    if (route !== undefined && PUBLIC_ROUTES.has(`${req.method} ${route}`)) return;
    if (!auth.isEnabled()) return;
    req.authSession = auth.authenticate(sessionToken(req));
    if (req.authSession === null) return reply.code(401).header('cache-control', 'no-store').send(LOCKED);
  });

  const lockMaybeOn = () => {
    try {
      return auth.isEnabled();
    } catch {
      return true;
    }
  };
  app.addHook('onSend', async (req, reply, payload) => {
    if (!reply.hasHeader('cache-control') && isApiRequest(req) && (lockMaybeOn() || !mayStore(req)))
      reply.header('cache-control', 'no-store');
    return payload;
  });
}
