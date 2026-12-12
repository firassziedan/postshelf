/** The server refuses writes that do not carry this header, which a page on another site cannot send. */
export const CSRF_HEADER = 'x-requested-by';
export const CSRF_VALUE = 'postshelf';

/** A failed request. `status` is 0 when the server could not be reached at all. */
export class ApiError extends Error {
  status: number;
  code: string;
  /** When a refusal for too many wrong passwords ends (epoch ms): the server's `retryAt`, when it sent one. */
  retryAt?: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Whether `error` is the server's refusal of a locked dashboard: a 401 LOCKED, never a wrong password's 401. */
export const isLockedError = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 401 && error.code === 'LOCKED';

const lockedListeners = new Set<() => void>();

/**
 * Calls `listener` after every answer that says the dashboard is locked, whichever request got it (a query, a
 * mutation, a request of its own, the upload): the app then forgets everything it holds (A14). Returns how to stop.
 */
export function onLocked(listener: () => void): () => void {
  lockedListeners.add(listener);
  return () => {
    lockedListeners.delete(listener);
  };
}

/**
 * The error for a failed answer, from its status and whatever body came with it. The server answers
 * `{ error, code }`; anything else (a dev proxy's 502, an HTML page) has no such body. Every failed answer passes
 * here, so this is where a LOCKED one is announced (see {@link onLocked}), in a microtask: what the listeners do never
 * gets in the way of making this error.
 */
export function apiErrorFrom(status: number, statusText: string, body: unknown): ApiError {
  if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
    const code = 'code' in body && typeof body.code === 'string' ? body.code : 'UNKNOWN';
    const error = new ApiError(status, code, body.error);
    if ('retryAt' in body && typeof body.retryAt === 'number') error.retryAt = body.retryAt;
    if (isLockedError(error)) queueMicrotask(() => lockedListeners.forEach((listener) => listener()));
    return error;
  }
  return new ApiError(status, 'HTTP_ERROR', statusText || `Request failed (${status})`);
}

async function failure(res: Response): Promise<ApiError> {
  return apiErrorFrom(res.status, res.statusText, await res.json().catch(() => null));
}

/** The page's signal: aborted as the page locks, and a new one at once for the requests after (see giveUpRequests). */
let page = new AbortController();

/**
 * The page has locked (A14d): every API request still on its way is given up, so that no answer that comes later can
 * put anything of the library back (a mutation's `onSuccess` writing into the emptied cache). Each rejects as the
 * LOCKED refusal it would have met, so it is as silent as one: no toast, no retry, no note kept. It is not announced:
 * the page has locked already. The lock's own requests (`/api/auth/...`) are never given up: they decide the lock (a
 * status read, a login, Lock now's logout, a change in Settings) and hold nothing of the library.
 */
export function giveUpRequests(): void {
  page.abort();
  page = new AbortController();
}

const givenUp = () => new ApiError(401, 'LOCKED', 'The dashboard is locked.');

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  keepalive?: boolean,
): Promise<T> {
  const lockSignal = path.startsWith('/api/auth/') ? null : page.signal;
  // Given up by the caller's signal or by the page's, whichever aborts first.
  const either = signal && lockSignal ? AbortSignal.any([signal, lockSignal]) : (signal ?? lockSignal ?? undefined);
  let answer: T;
  try {
    answer = await send<T>(method, path, body, either, keepalive);
  } catch (err) {
    throw lockSignal?.aborted ? givenUp() : err;
  }
  // Answered, but the page locked while the answer was read: given up all the same.
  if (lockSignal?.aborted) throw givenUp();
  return answer;
}

async function send<T>(
  method: string,
  path: string,
  body: unknown,
  signal: AbortSignal | undefined,
  keepalive: boolean | undefined,
): Promise<T> {
  const headers = new Headers({ [CSRF_HEADER]: CSRF_VALUE });
  let payload: FormData | string | undefined;
  if (body instanceof FormData) {
    // No content-type here: the browser adds multipart/form-data with the boundary.
    payload = body;
  } else if (body !== undefined) {
    headers.set('content-type', 'application/json');
    payload = JSON.stringify(body);
  }
  // Never declare a JSON body that is not there: Fastify answers an empty body with that header by a 400.

  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: payload, signal, keepalive });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(0, 'NETWORK', 'Cannot reach the dashboard server. Is it running?');
  }
  if (!res.ok) throw await failure(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * The JSON API. Every request carries the CSRF header; failures throw {@link ApiError}. A request still on its way as
 * the page locks is given up (see {@link giveUpRequests}).
 */
export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  /** `signal`: gives the request up (it then rejects with the abort, not an `ApiError`, unless the page locked too). */
  post: <T>(path: string, body?: unknown, options: { signal?: AbortSignal } = {}) =>
    request<T>('POST', path, body, options.signal),
  /** `keepalive`: the request is finished by the browser even if the page is closed or reloaded meanwhile. */
  patch: <T>(path: string, body?: unknown, options: { keepalive?: boolean } = {}) =>
    request<T>('PATCH', path, body, undefined, options.keepalive),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};
