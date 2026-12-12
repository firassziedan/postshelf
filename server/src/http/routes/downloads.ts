import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import type { AppConfig } from '../../config.ts';
import { removePostDir } from '../../downloads/files.ts';
import { minFreeGb, queueDownloads, setMinFreeGb } from '../../downloads/queue.ts';
import type { DownloadQueue } from '../../downloads/queue.ts';
import type { InstagramService } from '../../instagram/service.ts';
import { NotFoundError } from '../../library/errors.ts';
import { getPost } from '../../library/posts.ts';
import type { PostDetail } from '../../../../shared/types.ts';
import { idParam } from '../params.ts';
import { SELECTOR_SCHEMA, withDefaults } from './organize.ts';
import type { SelectorBody } from './organize.ts';

const QUEUE_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['selector'],
  properties: { selector: SELECTOR_SCHEMA },
};
const GUARD_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['minFreeGb'],
  properties: { minFreeGb: { type: 'integer', minimum: 1, maximum: 500 } },
};

const RESET = `UPDATE posts SET download_state = 'none', download_lane = NULL, download_requested_at = NULL, download_dir = NULL,
  download_bytes = NULL, download_error = NULL, downloaded_at = NULL WHERE id = ?`;

type Deps = { db: Database; config: AppConfig; downloads: DownloadQueue; instagram: Pick<InstagramService, 'events'> };

/** Downloads: queueing posts, the queue's status, Delete download, and the settings (the folder, the free-space guard). */
export function downloadRoutes(app: FastifyInstance, { db, config, downloads, instagram }: Deps): void {
  // One post by id is a Download click (interactive lane); anything else is background work. The queue looks at once.
  app.post<{ Body: { selector: SelectorBody } }>('/api/downloads', { schema: { body: QUEUE_BODY } }, async (req) => {
    const result = queueDownloads(db, withDefaults(req.body.selector));
    void downloads.wake();
    return result;
  });

  // The free space is measured for the answer, so Settings shows it as it is now.
  app.get('/api/downloads', async () => {
    await downloads.wake();
    return downloads.status();
  });

  // Delete download: a download under way is stopped, the post is reset before anything waits (so the queue cannot take
  // it up again), then its folder goes. Nothing outside the media folder is ever removed.
  app.delete<{ Params: { id: string } }>('/api/posts/:id/download', async (req): Promise<PostDetail> => {
    const id = idParam(req.params.id, 'Post id');
    const row = db.prepare('SELECT download_dir AS dir FROM posts WHERE id = ?').get(id) as { dir: string | null } | undefined;
    if (row === undefined) throw new NotFoundError(`Post ${id} not found`);
    const stopped = downloads.cancel(id);
    db.prepare(RESET).run(id);
    await stopped;
    if (row.dir !== null)
      await removePostDir(config.mediaDir, row.dir).catch((err) => console.error(`Downloads: could not remove the folder of post ${id}:`, err));
    instagram.events.publish({ type: 'cards', data: [{ id, downloadState: 'none' }] });
    void downloads.wake();
    return getPost(db, id) as PostDetail;
  });

  app.get('/api/settings/downloads', async () => ({ folder: config.mediaDir, minFreeGb: minFreeGb(db) }));

  app.put<{ Body: { minFreeGb: number } }>('/api/settings/downloads', { schema: { body: GUARD_BODY } }, async (req) => {
    setMinFreeGb(db, req.body.minFreeGb);
    await downloads.wake();
    return downloads.status();
  });
}
