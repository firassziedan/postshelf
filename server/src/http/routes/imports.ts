import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import type { ImportPreview } from '../../../../shared/types.ts';
import type { AppConfig } from '../../config.ts';
import { commitImport, discardImport, getPreview, listImports, stageImport } from '../../import/importer.ts';
import { ValidationError } from '../../library/errors.ts';
import { idParam } from '../params.ts';

type IdParams = { Params: { id: string } };

export interface ImportRouteDeps {
  db: Database;
  config: AppConfig;
  /** Largest accepted upload, per file. */
  maxUploadBytes: number;
}

const MAX_UPLOAD_FILES = 10;
const CUT_OFF = 'The upload was cut off before the whole file arrived, or is not valid multipart data';

/** A name that is safe as part of a file name: letters, digits, dot, dash and underscore only. */
const safeName = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-100);

/**
 * Reading the request failed in a way that is the client's doing: the body stopped early or is not valid
 * multipart. Disk errors (they carry a `syscall`), Fastify's own 4xx (size and count limits) and our
 * ValidationErrors keep their meaning.
 */
function asClientError(err: unknown): unknown {
  const { syscall, statusCode } = err as NodeJS.ErrnoException & { statusCode?: number };
  return syscall !== undefined || statusCode !== undefined || err instanceof ValidationError
    ? err
    : new ValidationError(CUT_OFF);
}

/**
 * Upload, preview, commit and discard of an export. Uploaded files only exist while they are being read:
 * whatever happens, they are deleted once staging is over, because the staged rows hold the data.
 * Registered as a plugin so the multipart parser only exists for these routes.
 */
export async function importRoutes(
  app: FastifyInstance,
  { db, config, maxUploadBytes }: ImportRouteDeps,
): Promise<void> {
  await app.register(multipart, { limits: { fileSize: maxUploadBytes, files: MAX_UPLOAD_FILES, fields: 0 } });

  app.get('/api/imports', async () => listImports(db));

  app.post('/api/imports', async (req): Promise<ImportPreview> => {
    if (!req.isMultipart()) throw new ValidationError('Upload the export files as multipart/form-data');
    await mkdir(config.importsDir, { recursive: true });
    const uploaded: { path: string; name: string }[] = [];
    try {
      const startedAt = Date.now();
      try {
        for await (const part of req.files()) {
          // When the body ends inside a file the parser destroys the part's stream. A stream that is already
          // destroyed never settles in `pipeline`, so it has to be refused here.
          if (part.file.destroyed) throw new ValidationError(CUT_OFF);
          const name = part.filename || 'upload.json';
          const path = join(config.importsDir, `${startedAt}-${uploaded.length}-${safeName(name)}`);
          uploaded.push({ path, name });
          // A file over the size limit arrives cut short; the multipart plugin then fails the next step of this
          // loop with a 413 (see errors.ts). Either way the `finally` below removes the partial copy.
          await pipeline(part.file, createWriteStream(path));
        }
      } catch (err) {
        throw asClientError(err);
      }
      if (uploaded.length === 0) throw new ValidationError('Choose at least one export file');
      return getPreview(db, await stageImport(db, uploaded));
    } finally {
      await Promise.all(uploaded.map((file) => rm(file.path, { force: true })));
    }
  });

  app.post<IdParams>('/api/imports/:id/commit', async (req) =>
    commitImport(db, idParam(req.params.id, 'Import id'), {
      backupsDir: config.backupsDir,
      // The import is committed by then; failing to delete an old backup is for the log, not for the user.
      onPruneError: (err) => req.log.error({ err }, 'could not delete old backups after an import'),
    }),
  );

  app.post<IdParams>('/api/imports/:id/discard', async (req) => {
    discardImport(db, idParam(req.params.id, 'Import id'));
    return { ok: true };
  });
}
