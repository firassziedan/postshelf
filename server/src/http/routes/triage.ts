import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import { normalizedQueryKey, parseLibraryQuery } from '../../../../shared/query.ts';
import type { Clock } from '../../instagram/clock.ts';
import { getTriageResume, saveTriagePosition } from '../../library/triage.ts';

/** `query` is a library query as the URL's search string holds it (`view=all&labels=1,3`); `postId` the post shown. */
const POSITION_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['query', 'postId'],
  properties: { query: { type: 'string', maxLength: 4096 }, postId: { type: 'integer', minimum: 1 } },
};

/** Triage's resume position, one per filter (see library/triage.ts); `clock` as postRoutes takes it. */
export function triageRoutes(app: FastifyInstance, db: Database, clock: Pick<Clock, 'now'>): void {
  // Where triage of the list these library parameters describe goes on from, or null. A grouped list is walked in group
  // order, its dates in the time zone `tz`, as GET /api/posts/ids has it.
  app.get('/api/triage/position', async (req) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    return getTriageResume(db, parseLibraryQuery(params), { timeZone: params.get('tz') ?? '', now: clock.now() });
  });

  // The post triage shows now, for the filter `query`. An unknown post is a 404.
  app.put<{ Body: { query: string; postId: number } }>('/api/triage/position', { schema: { body: POSITION_BODY } }, async (req, reply) => {
    const key = normalizedQueryKey(parseLibraryQuery(new URLSearchParams(req.body.query)));
    saveTriagePosition(db, key, req.body.postId);
    return reply.code(204).send();
  });
}
