import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiError } from './client.ts';
import { uploadImportFiles } from './uploadImport.ts';
import type { UploadProgress } from './uploadImport.ts';

// A fake XMLHttpRequest the test drives by hand: it records what the code does to it, and the test chooses
// when (and how) the "server" answers.

class FakeXhr {
  static last: FakeXhr;
  method = '';
  url = '';
  headers = new Map<string, string>();
  body: unknown;
  responseType = '';
  status = 0;
  statusText = '';
  responseText = '';
  aborted = false;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers.set(name.toLowerCase(), value);
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, text: string, statusText = '') {
    Object.assign(this, { status, responseText: text, statusText });
    this.onload?.();
  }
}

const realXhr = globalThis.XMLHttpRequest;
afterEach(() => {
  globalThis.XMLHttpRequest = realXhr;
});
const install = () => {
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
};

const file = (name = 'saved_posts.json', text = '[]') => new File([text], name, { type: 'application/json' });
const PREVIEW = { importId: 4, filenames: ['saved_posts.json'], newCount: 3 };

test('the files go out as multipart `files` parts, with the CSRF header and no content type', async () => {
  install();
  const sent = uploadImportFiles([file('saved_posts.json'), file('saved_posts_1.json')]);
  const xhr = FakeXhr.last;
  assert.equal(xhr.method, 'POST');
  assert.equal(xhr.url, '/api/imports');
  assert.equal(xhr.headers.get('x-requested-by'), 'postshelf');
  assert.equal(xhr.headers.has('content-type'), false, 'the browser must add the multipart boundary itself');
  const form = xhr.body as FormData;
  assert.ok(form instanceof FormData);
  assert.deepEqual(
    form.getAll('files').map((part) => (part as File).name),
    ['saved_posts.json', 'saved_posts_1.json'],
  );
  assert.deepEqual([...form.keys()], ['files', 'files'], 'and nothing else: the server refuses other fields');
  xhr.answer(200, JSON.stringify(PREVIEW));
  assert.deepEqual(await sent, PREVIEW);
});

test('progress is reported as bytes sent of bytes in all, and unmeasurable progress is skipped', async () => {
  install();
  const seen: UploadProgress[] = [];
  const sent = uploadImportFiles([file()], { onProgress: (p) => seen.push(p) });
  const xhr = FakeXhr.last;
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 400 });
  xhr.upload.onprogress?.({ lengthComputable: false, loaded: 150, total: 0 });
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 400, total: 400 });
  xhr.answer(200, JSON.stringify(PREVIEW));
  await sent;
  assert.deepEqual(seen, [
    { sent: 100, total: 400 },
    { sent: 400, total: 400 },
  ]);
});

test('a refused file is an ApiError carrying the server message word for word', async () => {
  install();
  const message = 'This does not look like an Instagram saved_posts export';
  const sent = uploadImportFiles([file('x.json', '{}')]);
  FakeXhr.last.answer(422, JSON.stringify({ error: message, code: 'EXPORT_FORMAT' }), 'Unprocessable Entity');
  await assert.rejects(sent, (err: unknown) => {
    assert.ok(err instanceof ApiError);
    assert.deepEqual([err.status, err.code, err.message], [422, 'EXPORT_FORMAT', message]);
    return true;
  });
});

test('an answer that is not the server error shape still gives a readable ApiError', async () => {
  install();
  const sent = uploadImportFiles([file()]);
  FakeXhr.last.answer(502, '<html>Bad gateway</html>', 'Bad Gateway');
  await assert.rejects(sent, { status: 502, code: 'HTTP_ERROR', message: 'Bad Gateway' });
});

test('a success with a body that is not JSON is an error, not a broken preview', async () => {
  install();
  const sent = uploadImportFiles([file()]);
  FakeXhr.last.answer(200, 'not json');
  await assert.rejects(sent, (err: unknown) => err instanceof ApiError && err.code === 'HTTP_ERROR');
});

test('a server that cannot be reached is an ApiError with status 0', async () => {
  install();
  const sent = uploadImportFiles([file()]);
  FakeXhr.last.onerror?.();
  await assert.rejects(sent, { status: 0, code: 'NETWORK', message: 'Cannot reach the dashboard server. Is it running?' });
});

test('cancelling stops the upload and rejects with an AbortError, not an ApiError', async () => {
  install();
  const controller = new AbortController();
  const sent = uploadImportFiles([file()], { signal: controller.signal });
  controller.abort();
  assert.equal(FakeXhr.last.aborted, true);
  await assert.rejects(sent, (err: unknown) => {
    assert.ok(!(err instanceof ApiError));
    assert.equal((err as Error).name, 'AbortError');
    return true;
  });
});

test('a signal that is already aborted sends nothing', async () => {
  install();
  FakeXhr.last = undefined as unknown as FakeXhr;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(uploadImportFiles([file()], { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(FakeXhr.last, undefined);
});
