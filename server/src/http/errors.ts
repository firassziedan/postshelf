import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { STATUS_CODES } from 'node:http';
import { ExportFormatError } from '../import/parseExport.ts';
import { ConflictError, NotFoundError, ValidationError } from '../library/errors.ts';

export type ApiError = { error: string; code: string };

// Limits raised by @fastify/multipart, worded for the person at the file picker.
const UPLOAD_LIMITS = new Map<string, ApiError>([
  ['FST_REQ_FILE_TOO_LARGE', { error: 'A file is larger than the upload limit', code: 'FILE_TOO_LARGE' }],
  ['FST_FILES_LIMIT', { error: 'Too many files: upload at most 10 at a time', code: 'UPLOAD_LIMIT' }],
  ['FST_FIELDS_LIMIT', { error: 'Unexpected form fields: send only the export files', code: 'UPLOAD_LIMIT' }],
  ['FST_PARTS_LIMIT', { error: 'Unexpected form fields: send only the export files', code: 'UPLOAD_LIMIT' }],
]);

const BUSY: ApiError = {
  error: 'The library is being written by another process (an import from the terminal?). Try again in a moment.',
  code: 'BUSY',
};

/** SQLite gave up waiting for a lock another connection holds (SQLITE_BUSY, extended codes included). */
function isBusy(err: unknown): boolean {
  const { code, errcode } = (err ?? {}) as { code?: unknown; errcode?: unknown };
  return code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' && (errcode & 0xff) === 5;
}

/** The status and body an error is answered with. Anything that is not a known client error is a bare 500. */
function describe(err: FastifyError): { status: number; body: ApiError } {
  if (isBusy(err)) return { status: 503, body: BUSY };
  if (err instanceof ValidationError) return { status: 400, body: { error: err.message, code: err.code } };
  if (err instanceof NotFoundError) return { status: 404, body: { error: err.message, code: err.code } };
  if (err instanceof ConflictError) return { status: 409, body: { error: err.message, code: err.code } };
  if (err instanceof ExportFormatError) return { status: 422, body: { error: err.message, code: err.code } };
  const uploadLimit = UPLOAD_LIMITS.get(err.code);
  if (uploadLimit) return { status: 413, body: uploadLimit };
  if (err.validation) return { status: 400, body: { error: err.message, code: 'VALIDATION' } };
  // Malformed JSON, unsupported media type and the like: Fastify already chose a 4xx status for them.
  if (err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500)
    return { status: err.statusCode, body: { error: err.message, code: 'BAD_REQUEST' } };
  return { status: 500, body: { error: 'Internal server error', code: 'INTERNAL' } };
}

/** Every failure leaves as `{ error, code }`; unexpected ones are logged and never expose their message. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const { status, body } = describe(err);
    if (status === 500) req.log.error({ err }, 'unhandled error');
    return reply.code(status).send(body);
  });
}

/**
 * Fastify's `frameworkErrors`: its answer to a request it cannot route, such as a path with a bad escape (`/%ZZ`). It
 * comes before every hook, and its body is the one Fastify sends by default for a bad path or a parameter too long, the
 * same for every path (A11); the router has no length limit and no route an async constraint, so only the first happens. A WebSocket
 * handshake is also closed once the answer is written: no hook ran for it, so neither the security guard's refusal nor
 * the WebSocket plugin's clean-up saw it, and its socket, which no parser reads any more, would stay open until the
 * server stops (and keep `close()` waiting for it).
 */
export function answerUnroutable(err: FastifyError, req: FastifyRequest, reply: FastifyReply): void {
  const status = err.statusCode ?? 500;
  const error = status < 500 ? 'Bad Request' : STATUS_CODES[status]; // Fastify says Bad Request for its 414 too
  const body = JSON.stringify({ error, code: err.code, message: err.message, statusCode: status });
  reply.hijack();
  // Node sets `upgrade` on a request that came as one (its 'upgrade' event); its types leave the flag out.
  if ((req.raw as { upgrade?: boolean }).upgrade === true) reply.raw.once('finish', () => req.raw.socket.destroy());
  reply.raw.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  reply.raw.end(body);
}
