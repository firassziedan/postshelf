import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiError, api, giveUpRequests, isLockedError, onLocked } from './client.ts';

type Seen = { path: string; method: string; headers: Headers; body: unknown; keepalive: boolean | undefined };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replaces fetch with a function that records the request and answers `respond`. */
function stubFetch(respond: () => Response | Promise<Response>): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    seen.push({
      path,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: init.body,
      keepalive: init.keepalive,
    });
    return respond();
  }) as typeof fetch;
  return seen;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

test('a POST can be given up: its signal reaches fetch, and giving up is no server error', async () => {
  let given: AbortSignal | null | undefined;
  globalThis.fetch = (async (_path: string, init: RequestInit) => {
    given = init.signal;
    throw init.signal?.reason ?? new Error('not aborted');
  }) as typeof fetch;
  const leave = new AbortController();
  leave.abort();
  await assert.rejects(api.post('/api/posts/1/enrich', undefined, { signal: leave.signal }), (err) => !(err instanceof ApiError));
  assert.equal(given?.reason, leave.signal.reason, "joined with the page's, which a lock aborts");
});

test("as the page locks, the requests on their way are given up as LOCKED, unannounced; the lock's own are not, and later ones go out", async () => {
  globalThis.fetch = ((path: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      if (path === '/api/labels') resolve(json([]));
    })) as typeof fetch;
  let announced = 0;
  const stop = onLocked(() => (announced += 1));
  try {
    const read = api.get('/api/counts');
    const write = api.patch('/api/posts/1', { note: 'ملاحظة' }, { keepalive: true });
    let own = 'on its way';
    api.get('/api/auth/status').then(
      () => (own = 'answered'),
      () => (own = 'given up'),
    );
    giveUpRequests();
    await assert.rejects(read, (err) => isLockedError(err));
    await assert.rejects(write, (err) => isLockedError(err));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(own, 'on its way', 'a status read, a login or a logout decides the lock: never given up');
    assert.equal(announced, 0, 'not announced: the page has locked already');
    assert.deepEqual(await api.get('/api/labels'), [], 'a request sent after it goes out as ever');
  } finally {
    stop();
  }
});

test('an answer read in full just as the page locks is given up all the same', async () => {
  let finish: (body: unknown) => void = () => {};
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: () => new Promise((resolve) => (finish = resolve)),
  })) as unknown as typeof fetch;
  const read = api.get('/api/counts');
  await new Promise((resolve) => setTimeout(resolve, 0));
  // In the same turn: its body is read, and a lock (a LOCKED answer elsewhere, say) purges before the read hears it.
  finish({ total: 1 });
  giveUpRequests();
  await assert.rejects(read, (err) => isLockedError(err));
});

test('every request, reads included, carries the CSRF header', async () => {
  const seen = stubFetch(() => json({ ok: true }));
  await api.get('/api/health');
  await api.post('/api/imports/1/discard');
  await api.patch('/api/posts/1', { watched: true });
  await api.put('/api/posts/1/labels/2');
  await api.del('/api/posts/1/labels/2');
  assert.deepEqual(
    seen.map((s) => s.method),
    ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  );
  for (const s of seen) assert.equal(s.headers.get('x-requested-by'), 'postshelf', s.method);
});

test('a JSON body is sent as JSON; a request without a body declares no content type', async () => {
  const seen = stubFetch(() => json({}));
  await api.patch('/api/posts/1', { note: 'خبز' });
  await api.post('/api/imports/1/commit');
  await api.put('/api/posts/1/folders/3');
  await api.del('/api/labels/3');
  await api.get('/api/counts');
  const [patch, ...bodyless] = seen;
  assert.equal(patch?.headers.get('content-type'), 'application/json');
  assert.equal(patch?.body, '{"note":"خبز"}');
  for (const s of bodyless) {
    assert.equal(s.headers.has('content-type'), false, `${s.method} ${s.path}`);
    assert.equal(s.body, undefined, `${s.method} ${s.path}`);
  }
});

test('a patch can ask the browser to finish it even if the page is closed meanwhile', async () => {
  const seen = stubFetch(() => json({}));
  await api.patch('/api/posts/1', { note: 'last words' }, { keepalive: true });
  await api.patch('/api/posts/1', { note: 'ordinary' });
  assert.deepEqual(
    seen.map((s) => s.keepalive),
    [true, undefined],
  );
  assert.equal(seen[0]?.headers.get('x-requested-by'), 'postshelf');
});

test('an upload goes out as the form itself, so the browser can add the multipart boundary', async () => {
  const seen = stubFetch(() => json({ importId: 1 }));
  const form = new FormData();
  form.append('files', new File(['[]'], 'saved_posts.json'));
  await api.post('/api/imports', form);
  assert.equal(seen[0]?.body, form);
  assert.equal(seen[0]?.headers.has('content-type'), false);
  assert.equal(seen[0]?.headers.get('x-requested-by'), 'postshelf');
});

test('a success is the parsed body; 204 is nothing', async () => {
  stubFetch(() => json({ total: 2, offset: 0, items: [] }));
  assert.deepEqual(await api.get('/api/posts'), { total: 2, offset: 0, items: [] });
  stubFetch(() => new Response(null, { status: 204 }));
  assert.equal(await api.put('/api/posts/1/labels/2'), undefined);
});

test('the server error body becomes an ApiError', async () => {
  stubFetch(() => json({ error: 'Post 9 not found', code: 'NOT_FOUND' }, 404));
  await assert.rejects(api.get('/api/posts/9'), (err: unknown) => {
    assert.ok(err instanceof ApiError);
    assert.ok(err instanceof Error);
    assert.deepEqual([err.status, err.code, err.message], [404, 'NOT_FOUND', 'Post 9 not found']);
    return true;
  });
  stubFetch(() => json({ error: 'The file is not a saved-posts export', code: 'EXPORT_FORMAT' }, 422));
  await assert.rejects(api.post('/api/imports', new FormData()), { status: 422, code: 'EXPORT_FORMAT' });
});

test('a refusal for too many tries keeps when it ends; other errors have no such time', async () => {
  stubFetch(() => json({ error: 'Too many wrong tries. Try again later.', code: 'TOO_MANY_ATTEMPTS', retryAt: 1_800_000_000_000 }, 429));
  await assert.rejects(api.post('/api/auth/login', { password: 'guess' }), {
    status: 429,
    code: 'TOO_MANY_ATTEMPTS',
    retryAt: 1_800_000_000_000,
  });
  stubFetch(() => json({ error: 'Post 9 not found', code: 'NOT_FOUND', retryAt: 'soon' }, 404));
  await assert.rejects(api.get('/api/posts/9'), (err: unknown) => err instanceof ApiError && err.retryAt === undefined);
});

test('an answer that is not the server error shape still gives a readable ApiError', async () => {
  stubFetch(() => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }));
  await assert.rejects(api.get('/api/counts'), {
    status: 502,
    code: 'HTTP_ERROR',
    message: 'Bad Gateway',
  });
  stubFetch(() => new Response('', { status: 500 }));
  await assert.rejects(api.get('/api/counts'), { status: 500, code: 'HTTP_ERROR', message: 'Request failed (500)' });
});

test('a server that cannot be reached is an ApiError with status 0', async () => {
  stubFetch(() => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(api.get('/api/health'), { status: 0, code: 'NETWORK' });
});

test('a request cancelled on purpose stays an abort, not an error to show', async () => {
  const controller = new AbortController();
  stubFetch(() => {
    controller.abort();
    return Promise.reject(controller.signal.reason);
  });
  await assert.rejects(api.get('/api/posts', controller.signal), (err: unknown) => {
    assert.ok(!(err instanceof ApiError));
    assert.equal((err as Error).name, 'AbortError');
    return true;
  });
});
