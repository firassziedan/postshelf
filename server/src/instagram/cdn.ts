import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

// The only outbound requests the server makes on its own: images and videos from Instagram's CDN, at the links the
// answers from Instagram carried. Nothing else is fetched, and no cookie is ever sent (spec §8.3).

/** Whether CDN requests name Instagram as their Referer. Off until the live spike (Task 23) shows one is needed (P17). */
export const CDN_SEND_REFERER = false;
/** The Referer a CDN request carries when it carries one. */
export const CDN_REFERER = 'https://www.instagram.com/';
/** Redirects followed at most, each one checked against the allow-list again. */
export const CDN_MAX_REDIRECTS = 3;
/** How long the CDN has to send an answer's headers. */
export const CDN_HEADER_TIMEOUT_MS = 30_000;

// A CDN host ends in one of these on a label boundary: `scontent.cdninstagram.com`, never `evilcdninstagram.com`.
const CDN_HOST_SUFFIXES = ['.cdninstagram.com', '.fbcdn.net'];
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Why a CDN request or download failed: what the link or the answer was, not how the network felt. */
export type CdnFailure = 'refused' | 'redirects' | 'timeout' | 'status' | 'type' | 'too_large';

/** A CDN request that was refused or failed. `status` is the CDN's HTTP status when it answered one. */
export class CdnError extends Error {
  readonly reason: CdnFailure;
  readonly status: number | null;

  constructor(reason: CdnFailure, message: string, status: number | null = null) {
    super(message);
    this.name = 'CdnError';
    this.reason = reason;
    this.status = status;
  }
}

/**
 * Whether the server may fetch `url`: https on the default port, no user name or password, no IP address, and a host
 * under `cdninstagram.com` or `fbcdn.net`. Otherwise only a plain http URL whose origin is exactly `testOrigin` (the
 * local stand-in for the CDN of tests and the mock) is allowed.
 */
export function isAllowedCdnUrl(url: string, testOrigin: string | null): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (testOrigin !== null && parsed.protocol === 'http:' && parsed.origin === testOrigin) return true;
  if (parsed.protocol !== 'https:' || parsed.port !== '') return false;
  // The URL parser has lower-cased the host and written any IPv4 address in dotted decimal.
  const host = parsed.hostname;
  if (host.startsWith('[') || /^[\d.]+$/.test(host)) return false;
  return CDN_HOST_SUFFIXES.some((suffix) => host.length > suffix.length && host.endsWith(suffix));
}

export type CdnFetchOptions = {
  /** The Chrome user agent the bridge reported, or null while it is not connected (then fetch's own is sent). */
  userAgent: string | null;
  /** A `Range` header, such as `bytes=0-65535`. */
  range?: string;
  signal?: AbortSignal;
  testOrigin: string | null;
  /** Overrides `CDN_SEND_REFERER`: the probe asks both ways. */
  sendReferer?: boolean;
  /** `CDN_HEADER_TIMEOUT_MS` unless a test needs it shorter. */
  headerTimeoutMs?: number;
};

/**
 * One GET from the CDN. Redirects are followed by hand, up to `CDN_MAX_REDIRECTS`, and every link (the first one and
 * each `Location`) must pass `isAllowedCdnUrl` before it is requested. The answer's headers must come within the
 * timeout. Resolves with the final answer, whatever its status; its body is the caller's to read or cancel.
 */
export async function cdnFetch(url: string, opts: CdnFetchOptions): Promise<Response> {
  const headers = new Headers({ accept: '*/*' });
  if (opts.userAgent) headers.set('user-agent', opts.userAgent);
  if (opts.range !== undefined) headers.set('range', opts.range);
  if (opts.sendReferer ?? CDN_SEND_REFERER) headers.set('referer', CDN_REFERER);

  const timer = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, timer.signal]) : timer.signal;
  const timedOut = new CdnError('timeout', 'The CDN did not answer in time.');
  const timeout = setTimeout(() => timer.abort(timedOut), opts.headerTimeoutMs ?? CDN_HEADER_TIMEOUT_MS);
  timeout.unref();
  try {
    let link = url;
    for (let hop = 0; ; hop++) {
      if (!isAllowedCdnUrl(link, opts.testOrigin))
        throw new CdnError('refused', "The media link does not point to Instagram's CDN.");
      let res: Response;
      try {
        res = await fetch(link, { headers, redirect: 'manual', credentials: 'omit', signal });
      } catch (err) {
        throw timer.signal.aborted ? timedOut : err;
      }
      const location = res.headers.get('location');
      if (!REDIRECT_STATUSES.has(res.status) || location === null) return res;
      await res.body?.cancel();
      if (hop >= CDN_MAX_REDIRECTS) throw new CdnError('redirects', 'The CDN redirected too many times.', res.status);
      link = URL.canParse(location, link) ? new URL(location, link).href : '';
    }
  } finally {
    clearTimeout(timeout);
  }
}

export type SaveCdnOptions = {
  userAgent: string | null;
  testOrigin: string | null;
  signal?: AbortSignal;
  /** The most bytes the file may have; a larger answer is dropped. */
  maxBytes: number;
  /** The content type the answer must have: `image/…` or `video/…`. */
  expect: 'image' | 'video';
  headerTimeoutMs?: number;
  /**
   * Called once the answer is accepted (with 0 bytes) and after each piece is written, with the bytes written so far
   * and the answer's `content-length` (null when it has none).
   */
  onProgress?: (bytes: number, totalBytes: number | null) => void;
};

/** Streams `res`'s body into `path`, counting: past `maxBytes` it stops with `too_large`. */
async function writeBody(res: Response, path: string, maxBytes: number, onProgress: (bytes: number) => void): Promise<number> {
  const file = await open(path, 'w');
  let bytes = 0;
  try {
    if (res.body === null) return 0;
    for await (const chunk of res.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new CdnError('too_large', 'The file from the CDN is larger than allowed.', res.status);
      await file.write(chunk);
      onProgress(bytes);
    }
  } finally {
    await file.close();
  }
  return bytes;
}

/**
 * Downloads one file from the CDN to `dest`. It is written to `<dest>.partial` and renamed only once it is complete,
 * so a file at `dest` is always whole. The answer must be a 200 of the expected type and at most `maxBytes` long. On
 * any failure the partial file is removed and the error is rethrown.
 */
export async function saveCdnFile(url: string, dest: string, opts: SaveCdnOptions): Promise<{ bytes: number; contentType: string }> {
  const partial = `${dest}.partial`;
  try {
    const { userAgent, testOrigin, signal, headerTimeoutMs } = opts;
    const res = await cdnFetch(url, { userAgent, testOrigin, signal, headerTimeoutMs });
    const refuse = async (error: CdnError): Promise<never> => {
      await res.body?.cancel();
      throw error;
    };
    if (res.status !== 200) await refuse(new CdnError('status', `The CDN answered ${res.status}.`, res.status));
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith(`${opts.expect}/`))
      await refuse(new CdnError('type', `The CDN did not answer with ${opts.expect === 'image' ? 'an image' : 'a video'}.`, res.status));
    const length = res.headers.get('content-length');
    if (Number(length) > opts.maxBytes)
      await refuse(new CdnError('too_large', 'The file from the CDN is larger than allowed.', res.status));
    await mkdir(dirname(dest), { recursive: true });
    const totalBytes = length !== null && /^\d+$/.test(length) ? Number(length) : null;
    opts.onProgress?.(0, totalBytes);
    const bytes = await writeBody(res, partial, opts.maxBytes, (written) => opts.onProgress?.(written, totalBytes));
    await rename(partial, dest);
    return { bytes, contentType };
  } catch (err) {
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }
}
