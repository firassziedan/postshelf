import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fromThisMac } from './security.ts';

const gzipAsync = promisify(gzip);

/** Below this an answer goes out as it is: gzip's own header and the CPU would cost more than they save. */
export const MIN_COMPRESS_BYTES = 1024;
/** Level 4 is most of level 6's saving at well under its cost: a 72,000-post id list in a few milliseconds. */
const GZIP_LEVEL = 4;

/** A quality value as RFC 9110 writes one (`0`, `0.5`, `1.000`); anything else is not read as a quality at all. */
const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * Whether an `accept-encoding` header accepts gzip: a `gzip` entry (or, with none, `*`) whose quality is above 0. An
 * entry whose quality cannot be read accepts nothing, so that a malformed header gets the plain answer, which every
 * client can read.
 */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  if (header === undefined) return false;
  let gzipQ: number | undefined;
  let anyQ: number | undefined;
  for (const entry of (Array.isArray(header) ? header.join(',') : header).split(',')) {
    const [coding = '', ...params] = entry.split(';').map((part) => part.trim());
    let q = 1;
    for (const param of params) {
      const [name = '', value = ''] = param.split('=').map((part) => part.trim());
      if (name.toLowerCase() === 'q') q = QVALUE.test(value) ? Number(value) : 0;
    }
    const name = coding.toLowerCase();
    if (name === 'gzip' || name === 'x-gzip') gzipQ = Math.max(gzipQ ?? 0, q);
    else if (name === '*') anyQ = Math.max(anyQ ?? 0, q);
  }
  return (gzipQ ?? anyQ ?? 0) > 0;
}

/** Whether a content-type header names JSON (`application/json`, or a `+json` type), whatever its parameters. */
export function isJsonType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const type = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return type === 'application/json' || (type.startsWith('application/') && type.endsWith('+json'));
}

/** A `vary` header's value with `accept-encoding` added: kept as it was when it names it already, or `*`. */
export function withAcceptEncoding(vary: unknown): string {
  const current = Array.isArray(vary) ? vary.join(', ') : typeof vary === 'string' ? vary : '';
  const names = current
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.some((name) => name === '*' || name.toLowerCase() === 'accept-encoding')) return names.join(', ');
  return [...names, 'accept-encoding'].join(', ');
}

/**
 * Whether an answer is one gzip could be worth it for, whatever the request offers: a JSON answer of 1 KB or more (a
 * string: what Fastify made of a route's object), a 200, to a request with a body to send and from another device. A
 * stream (a video, a thumbnail, a static file) never is, nor is an answer that is encoded already. This computer's own
 * requests never are: over loopback a smaller body saves nothing and gzip still costs its milliseconds.
 */
export function mayCompress(req: FastifyRequest, reply: FastifyReply, payload: unknown): payload is string {
  return (
    typeof payload === 'string' &&
    reply.statusCode === 200 &&
    req.method !== 'HEAD' &&
    !reply.hasHeader('content-encoding') &&
    isJsonType(reply.getHeader('content-type')) &&
    Buffer.byteLength(payload) >= MIN_COMPRESS_BYTES &&
    !fromThisMac(req)
  );
}

/**
 * Gzips the JSON API's larger answers to a phone that offers gzip: a list snapshot of 72,000 ids is about 413 KB as
 * it is and 175 KB gzipped, a window of 200 cards 88 KB and 20 KB. Registered after the security and lock hooks, so
 * that their headers (framing, cache-control) are set by the time it runs, and it changes none of them. Every answer
 * that could have been gzipped says `vary: accept-encoding`, gzipped or not, so that nothing that keeps a copy keys it
 * by the URL alone. A failure to compress (it should never happen) sends the answer plain: an error thrown here would
 * bypass the error handler.
 */
export function registerCompression(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (!mayCompress(req, reply, payload)) return payload;
    reply.header('vary', withAcceptEncoding(reply.getHeader('vary')));
    if (!acceptsGzip(req.headers['accept-encoding'])) return payload;
    let body: Buffer;
    try {
      body = await gzipAsync(payload, { level: GZIP_LEVEL });
    } catch {
      return payload;
    }
    // Fastify sets the length of the gzipped body once every hook has run.
    reply.removeHeader('content-length');
    reply.header('content-encoding', 'gzip');
    return body;
  });
}
