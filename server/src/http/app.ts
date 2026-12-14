import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { fastify } from 'fastify';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { MAX_UPLOAD_BYTES } from '../../../shared/limits.ts';
import { createAuthService } from '../auth/service.ts';
import type { AuthService } from '../auth/service.ts';
import { passkeyOrigins } from '../auth/webauthn.ts';
import type { AppConfig } from '../config.ts';
import { createDownloadQueue } from '../downloads/queue.ts';
import type { DownloadQueue } from '../downloads/queue.ts';
import type { InstagramService } from '../instagram/service.ts';
import type { NetworkInfo } from '../lan.ts';
import { registerAuthGuard } from './authGuard.ts';
import { registerCompression } from './compress.ts';
import { registerErrorHandling } from './errors.ts';
import type { ApiError } from './errors.ts';
import { answerUnroutable } from './errors.ts';
import { eventRoutes } from './events.ts';
import { authRoutes } from './routes/auth.ts';
import { BRIDGE_SOCKET_OPTIONS, bridgeGuard, bridgeRoutes } from './routes/bridge.ts';
import { downloadRoutes } from './routes/downloads.ts';
import { importRoutes } from './routes/imports.ts';
import { instagramRoutes } from './routes/instagram.ts';
import { mediaRoutes } from './routes/media.ts';
import { organizeRoutes } from './routes/organize.ts';
import { postRoutes } from './routes/posts.ts';
import { triageRoutes } from './routes/triage.ts';
import { isApiPath, registerSecurity } from './security.ts';

export interface AppDeps {
  db: Database;
  config: AppConfig;
  /** Instagram: the pacer and the bridge. Closing the app closes it. */
  instagram: InstagramService;
  /**
   * The download queue; closing the app closes it. One that is not started yet is made when none is given: then
   * nothing is downloaded until a caller starts it (the server does, once it listens).
   */
  downloads?: DownloadQueue;
  /**
   * The password lock. One is made over `db`, on the Instagram service's clock, when none is given: it says nothing
   * about FileVault (the server passes its own, with FileVault's check).
   */
  auth?: AuthService;
  /** Log unexpected (500) errors to stdout. Off by default so tests stay quiet. */
  logger?: boolean;
  /** Largest accepted upload, per file. Defaults to 2 GiB; smaller only in tests. */
  maxUploadBytes?: number;
  /** How often an idle event stream gets a comment. 25 s by default; shorter only in tests. */
  keepAliveMs?: number;
  /** How often open event streams are checked against their sessions. 30 s by default; shorter only in tests. */
  sessionSweepMs?: number;
  /** Where this computer's network addresses and name are read while phone access is on: `node:os` unless a test says. */
  network?: NetworkInfo;
  /** Tests only: called with every route as it is registered, so that a test can go through all of them. */
  onRoute?: (route: RouteOptions) => void;
}

const NOT_FOUND: ApiError = { error: 'Not found', code: 'NOT_FOUND' };

/**
 * True for the built bundle's folder (`/assets`, `/assets/...`). A file missing there is a 404, never the app shell:
 * after a rebuild, a tab left open that loads a chunk of the old build must get a clear error, not HTML with a 200.
 */
const isAssetPath = (url: string): boolean => /^\/assets(?:[/?]|$)/.test(url);

/** The JSON API, plus the built web app (when there is one) for every other GET. */
export async function buildApp({
  db,
  config,
  instagram,
  downloads = createDownloadQueue({ db, config, svc: instagram }),
  auth = createAuthService({ db, clock: instagram.clock, passkeyOrigins: passkeyOrigins(config.allowedOrigins) }),
  logger = false,
  maxUploadBytes = MAX_UPLOAD_BYTES,
  keepAliveMs,
  sessionSweepMs,
  network,
  onRoute,
}: AppDeps): Promise<FastifyInstance> {
  const app = fastify({
    logger: logger ? { level: 'error' } : false,
    // Bodies are checked exactly as written: no coercing "yes" or 1 into a boolean, no silently dropped fields.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // No parameter is too long for the router. Its own answer to one (a 414 past 100 characters) comes before every
    // hook, the lock's guard included, so a locked server would tell which routes exist (A11). Node's header limit
    // already bounds the request line, no route matches by a regex, and every route checks its parameters itself.
    routerOptions: { maxParamLength: Number.MAX_SAFE_INTEGER },
    // A path the router cannot decode is answered before every hook: a WebSocket handshake to one is closed after it.
    frameworkErrors: answerUnroutable,
  });
  if (onRoute) app.addHook('onRoute', onRoute);
  // Registered before the security guard, so that its own hook has marked a WebSocket handshake by the time the
  // guard refuses one: the plugin then destroys the refused socket once the 403 is sent.
  await app.register(fastifyWebsocket, BRIDGE_SOCKET_OPTIONS);
  // Before the plugin's own listener: a handshake that arrives while its connection still has a response on the way
  // (pipelined behind a request, or behind an open event stream) cannot be answered, as the plugin cannot give it the
  // socket. The plugin only logs that, and no hook or clean-up ever sees the request, so the socket, which no parser
  // reads any more, would stay open until the server stops (and keep `close()` waiting). It is dropped instead.
  app.server.prependListener('upgrade', (_req, socket: Socket & { _httpMessage?: unknown }) => {
    if (socket._httpMessage) socket.destroy();
  });
  registerSecurity(app, config, bridgeGuard(db), auth, network);
  // After the security hook, so that the Host, cross-site, CSRF and Origin checks still come first.
  registerAuthGuard(app, auth);
  // After both, so that its onSend runs once theirs have set the framing and cache-control headers.
  registerCompression(app);
  registerErrorHandling(app);
  // Downloads stop first, so that none writes a failure for a refresh the closing service gave up; then the bridge
  // socket, its pings and the pacer's timers (all before the server waits for connections).
  app.addHook('preClose', async () => {
    await downloads.close();
    instagram.close();
  });

  app.get('/api/health', async () => ({ ok: true }));
  authRoutes(app, { auth, phoneAccess: config.lan });
  postRoutes(app, db, instagram.clock);
  organizeRoutes(app, db);
  triageRoutes(app, db, instagram.clock);
  await app.register(importRoutes, { db, config, maxUploadBytes });
  bridgeRoutes(app, instagram.hub);
  instagramRoutes(app, { db, instagram, config });
  mediaRoutes(app, { db, config, instagram, downloads, auth });
  downloadRoutes(app, { db, config, downloads, instagram });
  eventRoutes(app, instagram, downloads, { auth, keepAliveMs, sweepMs: sessionSweepMs });

  const hasWebApp = existsSync(join(config.webDistDir, 'index.html'));
  if (hasWebApp) await app.register(fastifyStatic, { root: config.webDistDir });
  app.setNotFoundHandler((req, reply) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    // Client-side routes (/folders/3) are answered with the app; a mistyped API path or a missing asset stays a JSON
    // 404. Static files are outside the lock's guard, so that 404 is the same whether the lock is on or off (A11).
    if (hasWebApp && isRead && !isApiPath(req.url) && !isAssetPath(req.url)) return reply.sendFile('index.html');
    return reply.code(404).send(NOT_FOUND);
  });
  return app;
}
