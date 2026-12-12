import type { FastifyInstance } from 'fastify';
import type { ServerEvent } from '../../../shared/instagram.ts';
import type { AuthService } from '../auth/service.ts';
import type { DownloadQueue } from '../downloads/queue.ts';
import type { InstagramService } from '../instagram/service.ts';
import { RESPONSE_HEADERS } from './security.ts';

export type { CardPatch, DownloadsStatus, ServerEvent, SyncStatus } from '../../../shared/instagram.ts';

/** Live updates for the web app: whatever is published goes to every subscriber at that moment. */
export type ServerEvents = {
  publish(e: ServerEvent): void;
  /** Returns the function that unsubscribes. */
  subscribe(fn: (e: ServerEvent) => void): () => void;
};

/** A comment line goes out this often, so that proxies and the browser keep an idle stream open. */
export const KEEP_ALIVE_MS = 25_000;
/** Open streams are checked against their sessions this often: an expiry is not announced (A13). */
export const SESSION_SWEEP_MS = 30_000;

export function createServerEvents(): ServerEvents {
  const subscribers = new Set<(e: ServerEvent) => void>();
  return {
    publish(e) {
      for (const fn of [...subscribers]) {
        try {
          fn(e);
        } catch (err) {
          console.error('Server events: a subscriber failed:', err);
        }
      }
    },
    subscribe(fn) {
      const entry = (e: ServerEvent) => fn(e);
      subscribers.add(entry);
      return () => {
        subscribers.delete(entry);
      };
    },
  };
}

/**
 * `GET /api/events`: a Server-Sent Events stream of `instagram`, `sync` and `downloads` (all three on connect, then on
 * each change) and `cards` events. The sync's and the queue's status on connect let a page opened mid-sync or
 * mid-download show the progress at once, and let a page that reconnects catch up. The reply is hijacked, so the
 * security headers every other answer gets are written here by hand. A stream ends when its client goes away, and
 * every open stream ends when the app closes (it would otherwise keep the server from closing).
 *
 * A stream also ends with the session it was opened with (A13): at once when that session logs out or every session
 * ends (the lock turned on or off, a new password, a new lock-after), and at the next sweep once it has expired. While
 * the lock is on, the sweep also ends a stream opened without a session. A sweep that cannot read the sessions (the
 * database fails) ends every stream instead, as the guard refuses every private request then: an error thrown from
 * its timer would end the whole server.
 */
export function eventRoutes(
  app: FastifyInstance,
  instagram: InstagramService,
  downloads: Pick<DownloadQueue, 'status'>,
  { auth, keepAliveMs = KEEP_ALIVE_MS, sweepMs = SESSION_SWEEP_MS }: { auth: AuthService; keepAliveMs?: number; sweepMs?: number },
): void {
  /** Each open stream's `end`, with the hash of the session it was opened with (null: opened while the lock was off). */
  const streams = new Map<() => void, string | null>();
  const endWhere = (ends: (session: string | null) => boolean) => {
    for (const [end, session] of [...streams]) if (ends(session)) end();
  };
  const stopListening = auth.onSessionsEnded((ended) =>
    endWhere((session) => ended === 'all' || (session !== null && ended.includes(session))),
  );
  const sweep = setInterval(() => {
    if (streams.size === 0) return;
    try {
      if (auth.isEnabled()) endWhere((session) => session === null || !auth.isLive(session));
    } catch (err) {
      console.error("Server events: could not check the streams' sessions; ending them:", err);
      endWhere(() => true);
    }
  }, sweepMs);
  sweep.unref();
  app.addHook('preClose', async () => {
    clearInterval(sweep);
    stopListening();
    endWhere(() => true);
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...RESPONSE_HEADERS });
    let open = true;
    const write = (chunk: string) => {
      if (open && !res.destroyed && !res.writableEnded) res.write(chunk);
    };
    const send = (e: ServerEvent) => write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
    const unsubscribe = instagram.events.subscribe(send);
    const keepAlive = setInterval(() => write(': keep-alive\n\n'), keepAliveMs);
    keepAlive.unref();
    const end = () => {
      if (!open) return;
      open = false;
      clearInterval(keepAlive);
      unsubscribe();
      streams.delete(end);
      if (!res.writableEnded) res.end();
    };
    streams.set(end, req.authSession?.tokenHash ?? null);
    // The response closes when the client goes away (or once it has ended); a write error ends the stream too.
    res.on('close', end);
    res.on('error', end);
    try {
      send({ type: 'instagram', data: instagram.status() });
      send({ type: 'sync', data: instagram.sync.status() });
      send({ type: 'downloads', data: downloads.status() });
    } catch (err) {
      console.error('Server events: could not read the statuses to send on connect:', err);
      end();
    }
  });
}
