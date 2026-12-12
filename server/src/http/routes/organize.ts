import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import { DEFAULT_QUERY } from '../../../../shared/types.ts';
import type { BulkAction, BulkSelector, LibraryQuery } from '../../../../shared/types.ts';
import { GROUPINGS, KINDS, MAX_OWNER_LENGTH, SORTS, VIEWS } from '../../../../shared/query.ts';
import { applyBulk } from '../../library/bulk.ts';
import { getSidebarCounts } from '../../library/counts.ts';
import { createFolder, deleteFolder, listFolders, setPostFolder, updateFolder } from '../../library/folders.ts';
import { NotFoundError, ValidationError } from '../../library/errors.ts';
import { createLabel, deleteLabel, listLabels, setPostLabel, updateLabel } from '../../library/labels.ts';
import { getProfile, listProfiles } from '../../library/profiles.ts';
import { idParam } from '../params.ts';

const object = (properties: object, required: string[] = []) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const text = { type: 'string' };
const whole = { type: 'integer' };
const wholeOrNull = { type: ['integer', 'null'] };
const wholes = { type: 'array', items: whole };

const LABEL_CREATE = object({ name: text, color: text }, ['name', 'color']);
const LABEL_PATCH = object({ name: text, color: text });
const FOLDER_CREATE = object({ name: text, emoji: { type: ['string', 'null'] } }, ['name']);
const FOLDER_PATCH = object({ name: text, emoji: { type: ['string', 'null'] }, position: { type: 'integer', minimum: 0 } });

// A bulk query may leave fields out: they take the defaults, exactly as a library URL with missing parameters does.
const BULK_QUERY = object({
  view: { type: 'string', enum: VIEWS },
  q: text,
  kinds: { type: 'array', items: { type: 'string', enum: KINDS } },
  labelIds: wholes,
  folderId: wholeOrNull,
  savedFrom: wholeOrNull,
  savedTo: wholeOrNull,
  isPrivate: { type: ['boolean', 'null'] },
  owner: { type: ['string', 'null'], minLength: 1, maxLength: MAX_OWNER_LENGTH },
  sort: { type: 'string', enum: SORTS },
  // A select-all sends the library's query whole; its grouping orders the list but changes nothing it holds.
  group: { type: 'string', enum: GROUPINGS },
});
/** A bulk selector as a request body holds it: a list of ids, or a query (see BULK_QUERY) minus unticked ids. */
export const SELECTOR_SCHEMA = {
  oneOf: [
    object({ ids: wholes }, ['ids']),
    object({ query: BULK_QUERY, excludeIds: wholes }, ['query', 'excludeIds']),
  ],
};
const BULK_BODY = object(
  {
    selector: SELECTOR_SCHEMA,
    action: {
      oneOf: [
        object({ type: { type: 'string', const: 'watched' }, value: { type: 'boolean' } }, ['type', 'value']),
        object({ type: { type: 'string', const: 'trash' }, value: { type: 'boolean' } }, ['type', 'value']),
        object({ type: { type: 'string', enum: ['addLabel', 'removeLabel'] }, labelId: whole }, ['type', 'labelId']),
        object(
          { type: { type: 'string', enum: ['addToFolder', 'removeFromFolder'] }, folderId: whole },
          ['type', 'folderId'],
        ),
      ],
    },
  },
  ['selector', 'action'],
);

type IdParams = { Params: { id: string } };
type LinkParams = { Params: { id: string; labelId: string } };
type FolderLinkParams = { Params: { id: string; folderId: string } };
/** A selector as the request sent it: a query may leave fields out. */
export type SelectorBody = { ids: number[] } | { query: Partial<LibraryQuery>; excludeIds: number[] };
type BulkBody = { selector: SelectorBody; action: BulkAction };

/** The selector with a query's missing fields at their defaults, as a library URL without them reads. */
export const withDefaults = (selector: SelectorBody): BulkSelector =>
  'query' in selector
    ? { query: { ...DEFAULT_QUERY, ...selector.query }, excludeIds: selector.excludeIds }
    : selector;

export function organizeRoutes(app: FastifyInstance, db: Database): void {
  app.get('/api/labels', async () => listLabels(db));
  app.post<{ Body: { name: string; color: string } }>(
    '/api/labels',
    { schema: { body: LABEL_CREATE } },
    async (req, reply) => {
      reply.code(201);
      return createLabel(db, req.body);
    },
  );
  app.patch<IdParams & { Body: { name?: string; color?: string } }>(
    '/api/labels/:id',
    { schema: { body: LABEL_PATCH } },
    async (req) => updateLabel(db, idParam(req.params.id, 'Label id'), req.body),
  );
  app.delete<IdParams>('/api/labels/:id', async (req, reply) => {
    deleteLabel(db, idParam(req.params.id, 'Label id'));
    return reply.code(204).send();
  });

  app.get('/api/folders', async () => listFolders(db));
  app.post<{ Body: { name: string; emoji?: string | null } }>(
    '/api/folders',
    { schema: { body: FOLDER_CREATE } },
    async (req, reply) => {
      reply.code(201);
      return createFolder(db, req.body);
    },
  );
  app.patch<IdParams & { Body: { name?: string; emoji?: string | null; position?: number } }>(
    '/api/folders/:id',
    { schema: { body: FOLDER_PATCH } },
    async (req) => updateFolder(db, idParam(req.params.id, 'Folder id'), req.body),
  );
  app.delete<IdParams>('/api/folders/:id', async (req, reply) => {
    deleteFolder(db, idParam(req.params.id, 'Folder id'));
    return reply.code(204).send();
  });

  for (const [method, on] of [['PUT', true], ['DELETE', false]] as const) {
    app.route<LinkParams>({
      method,
      url: '/api/posts/:id/labels/:labelId',
      handler: async (req, reply) => {
        setPostLabel(db, idParam(req.params.id, 'Post id'), idParam(req.params.labelId, 'Label id'), on);
        return reply.code(204).send();
      },
    });
    app.route<FolderLinkParams>({
      method,
      url: '/api/posts/:id/folders/:folderId',
      handler: async (req, reply) => {
        setPostFolder(db, idParam(req.params.id, 'Post id'), idParam(req.params.folderId, 'Folder id'), on);
        return reply.code(204).send();
      },
    });
  }

  app.post<{ Body: BulkBody }>('/api/bulk', { schema: { body: BULK_BODY } }, async (req) =>
    applyBulk(db, withDefaults(req.body.selector), req.body.action),
  );

  app.get('/api/counts', async () => getSidebarCounts(db));

  // The accounts with enough saved posts to have a profile, most saved first; `limit=n` keeps the first n.
  app.get('/api/profiles', async (req) => {
    const raw = new URL(req.url, 'http://localhost').searchParams.get('limit');
    if (raw !== null && !/^[1-9]\d{0,5}$/.test(raw)) throw new ValidationError('limit must be a positive whole number');
    return listProfiles(db, raw === null ? {} : { limit: Number(raw) });
  });

  app.get<{ Params: { username: string } }>('/api/profiles/:username', async (req) => {
    const { username } = req.params;
    if (username === '' || username.length > MAX_OWNER_LENGTH) throw new ValidationError('Unknown account');
    const profile = getProfile(db, username);
    if (!profile) throw new NotFoundError(`No saved posts of @${username}`);
    return profile;
  });
}
