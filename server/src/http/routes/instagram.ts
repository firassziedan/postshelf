import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import type { InstagramStatus } from '../../../../shared/instagram.ts';
import { getPairingCode, regeneratePairingCode } from '../../bridge/pairing.ts';
import type { AppConfig } from '../../config.ts';
import { runProbe } from '../../instagram/probe.ts';
import type { InstagramService } from '../../instagram/service.ts';
import { recentRequests } from '../../instagram/requestLog.ts';
import { ValidationError } from '../../library/errors.ts';
import type { ApiError } from '../errors.ts';
import { onlyFromThisMac } from '../security.ts';

const DEFAULT_REQUESTS = 50;
const MAX_REQUESTS = 200;

const PROBE_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['feedPages', 'mediaInfo'],
  properties: {
    feedPages: { type: 'integer', minimum: 1, maximum: 3 },
    mediaInfo: { type: 'array', maxItems: 3, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } },
  },
};
type ProbeBody = { feedPages: 1 | 2 | 3; mediaInfo: string[] };

const SYNC_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: { action: { type: 'string', enum: ['start', 'stop', 'now'] } },
};
type SyncBody = { action: 'start' | 'stop' | 'now' };

/** Why a probe cannot start now, in words for Settings; null when it can. It would otherwise wait, or never run. */
function probeRefusal({ bridge, pacer }: InstagramStatus): string | null {
  if (!bridge.connected) return 'PostShelf Bridge is not connected. Open Chrome with the extension, then try again.';
  if (pacer.pause !== null) return 'Instagram is paused. Press Resume first.';
  if (pacer.backoffUntil !== null) return 'Instagram asked to slow down. Try again in a few minutes.';
  if (pacer.background.resetAt !== null) return 'The background budget for Instagram is used up. Try again later.';
  return null;
}

/** `limit=`: a whole number from 1 to `MAX_REQUESTS`, or the default when absent. */
function limitParam(raw: string | null): number {
  if (raw === null) return DEFAULT_REQUESTS;
  const limit = /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  if (limit < 1 || limit > MAX_REQUESTS) throw new ValidationError(`limit must be a whole number from 1 to ${MAX_REQUESTS}`);
  return limit;
}

type Deps = { db: Database; instagram: InstagramService; config: AppConfig };

/** The pairing code is shown, and made anew, only on this computer, where PostShelf Bridge runs (L5). */
const ON_THIS_MAC = {
  onRequest: onlyFromThisMac({ error: 'PostShelf Bridge can be paired only on the computer this dashboard runs on.', code: 'ONLY_ON_THIS_MAC' }),
};

/**
 * Instagram's status, the pairing code, the Pause switch, the user's activity, the request log, the probe and the
 * saved-posts sync's Start, Stop and Sync now.
 */
export function instagramRoutes(app: FastifyInstance, { db, instagram, config }: Deps): void {
  app.get('/api/instagram/status', async () => instagram.status());

  // The code is a secret between the dashboard and the extension: no cache may keep a copy.
  app.get('/api/instagram/pairing', ON_THIS_MAC, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return { code: getPairingCode(db) };
  });

  app.post('/api/instagram/pairing/regenerate', ON_THIS_MAC, async (_req, reply) => {
    const code = regeneratePairingCode(db);
    instagram.hub.disconnect(); // the open socket was let in with the old code
    reply.header('cache-control', 'no-store');
    return { code };
  });

  app.post('/api/instagram/pause', async () => {
    instagram.pacer.pause();
    return instagram.status();
  });

  app.post('/api/instagram/resume', async () => {
    instagram.pacer.resume();
    return instagram.status();
  });

  app.post('/api/instagram/activity', async (_req, reply) => {
    instagram.pacer.noteActivity();
    return reply.code(204).send();
  });

  app.get('/api/instagram/sync', async () => instagram.sync.status());

  app.post<{ Body: SyncBody }>('/api/instagram/sync', { schema: { body: SYNC_BODY } }, async (req) => {
    const { sync } = instagram;
    if (req.body.action === 'start') sync.start();
    else if (req.body.action === 'stop') sync.stop();
    else sync.runNow();
    return sync.status();
  });

  app.get('/api/instagram/requests', async (req) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    return recentRequests(db, limitParam(params.get('limit')));
  });

  // A test of the connection (Settings) or the live spike (Task 23): it answers once every request is done. A caller
  // that goes away cancels what is still to come.
  app.post<{ Body: ProbeBody }>('/api/instagram/probe', { schema: { body: PROBE_BODY } }, async (req, reply) => {
    const refusal = probeRefusal(instagram.status());
    if (refusal !== null) return reply.code(409).send({ error: refusal, code: 'NOT_READY' } satisfies ApiError);
    const gone = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableFinished) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      return await runProbe(instagram, { ...req.body, testOrigin: config.testCdnOrigin, signal: gone.signal });
    } finally {
      reply.raw.off('close', onClose);
    }
  });
}
