import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import { parseLibraryQuery } from '../../../../shared/query.ts';
import { NotFoundError, ValidationError } from '../../library/errors.ts';
import { getPost, updatePost } from '../../library/posts.ts';
import type { Clock } from '../../instagram/clock.ts';
import { cardsByIds, listPosts, selectListIds } from '../../library/query.ts';
import { idParam, isIdLike } from '../params.ts';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
/** Most cards one request can ask for by id: a list window is 200. */
const MAX_CARD_IDS = 500;

const PATCH_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: { watched: { type: 'boolean' }, note: { type: 'string' } },
};

/** A whole-number query parameter, or `fallback` when absent. */
function intParam(raw: string | null, name: string, fallback: number): number {
  if (raw === null) return fallback;
  if (!/^-?\d{1,15}$/.test(raw)) throw new ValidationError(`${name} must be a whole number`);
  return Number(raw);
}

/** `ids=1,2,3`: 1 to MAX_CARD_IDS positive whole numbers. */
function idsParam(raw: string | null): number[] {
  const parts = raw === null || raw === '' ? [] : raw.split(',');
  if (parts.length === 0 || parts.length > MAX_CARD_IDS)
    throw new ValidationError(`ids must list 1 to ${MAX_CARD_IDS} post ids`);
  return parts.map((part) => idParam(part, 'Each post id'));
}

/** `clock.now()` (epoch ms) is what a grouped list's Today, Yesterday, This week and this year are read from. */
export function postRoutes(app: FastifyInstance, db: Database, clock: Pick<Clock, 'now'>): void {
  app.get('/api/posts', async (req) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const offset = intParam(params.get('offset'), 'offset', 0);
    if (offset < 0) throw new ValidationError('offset must be 0 or more');
    const limit = Math.min(MAX_LIMIT, Math.max(1, intParam(params.get('limit'), 'limit', DEFAULT_LIMIT)));
    const { total, items } = listPosts(db, parseLibraryQuery(params), offset, limit);
    return { total, offset, items };
  });

  // A list's snapshot: the id of every post the query matches, in its order. The web app pages through this
  // fixed list (below) instead of by offset, so edits that take posts out of the view while it is on screen
  // cannot shift the posts of windows loaded later. With `group`, the ids come in group order, with the groups; their
  // dates are read in the browser's time zone, `tz` (an IANA name; missing or invalid is UTC).
  app.get('/api/posts/ids', async (req) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    return selectListIds(db, parseLibraryQuery(params), { timeZone: params.get('tz') ?? '', now: clock.now() });
  });

  // Cards for a slice of a snapshot, in the order asked. Posts that no longer exist are left out.
  // (These two fixed paths win over the shortcode route below; no real shortcode is that short.)
  app.get('/api/posts/cards', async (req) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    return { items: cardsByIds(db, idsParam(params.get('ids'))) };
  });

  app.get<{ Params: { idOrShortcode: string } }>('/api/posts/:idOrShortcode', async (req) => {
    const key = req.params.idOrShortcode;
    // A shortcode made only of digits is still found, by the second lookup.
    const post = (isIdLike(key) ? getPost(db, Number(key)) : null) ?? getPost(db, key);
    if (!post) throw new NotFoundError(`Post ${key} not found`);
    return post;
  });

  app.patch<{ Params: { id: string }; Body: { watched?: boolean; note?: string } }>(
    '/api/posts/:id',
    { schema: { body: PATCH_BODY } },
    async (req) => updatePost(db, idParam(req.params.id, 'Post id'), req.body),
  );
}
