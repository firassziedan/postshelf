import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MutationObserver, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import type { ImportResult, PostCard } from '../../shared/types.ts';
import { ApiError } from './api/client.ts';
import {
  postIdsOptions,
  postsWindowOptions,
  queryKeys,
  useBulk,
  useCommitImport,
  useCreateFolder,
  useCreateLabel,
  useDeleteFolder,
  useDeleteLabel,
  useDiscardImport,
  useSetPostFolder,
  useSetPostLabel,
  useUpdateFolder,
  useUpdateLabel,
  useUpdatePost,
  useUploadImport,
} from './api/hooks.ts';
import type { PostsPage } from './api/hooks.ts';
import { card as postCard } from './api/testFixtures.ts';
import { createQueryClient, errorMessage } from './queryClient.ts';
import { createToasts } from './state/toasts.ts';

// The real mutation hooks on a client built the way the app builds it, with a fake `fetch`: a failed
// request must surface as a toast without any component doing anything about it.

const realFetch = globalThis.fetch;
const realXhr = globalThis.XMLHttpRequest;
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.XMLHttpRequest = realXhr;
});

const answer = (status: number, body?: unknown) => {
  globalThis.fetch = (async () =>
    status === 204 ? new Response(null, { status }) : Response.json(body ?? {}, { status })) as typeof fetch;
};

// Every post saved at the same moment, with no caption.
const card = (id: number): PostCard => postCard(id, { captionPreview: '', savedAt: 1_700_000_000 });

function setup() {
  const toasts = createToasts();
  const qc = createQueryClient(toasts);
  qc.setQueryData(postsWindowOptions(DEFAULT_QUERY, 0).queryKey, { total: 1, offset: 0, items: [card(1)] } satisfies PostsPage);
  const hooks = {} as {
    bulk: ReturnType<typeof useBulk>;
    update: ReturnType<typeof useUpdatePost>;
    setLabel: ReturnType<typeof useSetPostLabel>;
    setFolder: ReturnType<typeof useSetPostFolder>;
    createLabel: ReturnType<typeof useCreateLabel>;
    updateLabel: ReturnType<typeof useUpdateLabel>;
    deleteLabel: ReturnType<typeof useDeleteLabel>;
    createFolder: ReturnType<typeof useCreateFolder>;
    updateFolder: ReturnType<typeof useUpdateFolder>;
    deleteFolder: ReturnType<typeof useDeleteFolder>;
    uploadImport: ReturnType<typeof useUploadImport>;
    commitImport: ReturnType<typeof useCommitImport>;
    discardImport: ReturnType<typeof useDiscardImport>;
  };
  function Probe() {
    hooks.bulk = useBulk();
    hooks.update = useUpdatePost();
    hooks.setLabel = useSetPostLabel();
    hooks.setFolder = useSetPostFolder();
    hooks.createLabel = useCreateLabel();
    hooks.updateLabel = useUpdateLabel();
    hooks.deleteLabel = useDeleteLabel();
    hooks.createFolder = useCreateFolder();
    hooks.updateFolder = useUpdateFolder();
    hooks.deleteFolder = useDeleteFolder();
    hooks.uploadImport = useUploadImport();
    hooks.commitImport = useCommitImport();
    hooks.discardImport = useDiscardImport();
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  const shown = () => toasts.getSnapshot().map((t) => [t.kind, t.message]);
  return { qc, hooks, shown };
}

test('a failed bulk action raises an error toast with the server message', async () => {
  const { hooks, shown } = setup();
  answer(404, { error: 'Label not found', code: 'NOT_FOUND' });
  await assert.rejects(
    hooks.bulk.mutateAsync({ selector: { ids: [1] }, action: { type: 'addLabel', labelId: 9 } }),
    { status: 404 },
  );
  assert.deepEqual(shown(), [['error', 'Label not found']]);
});

test('a failed optimistic edit rolls back and also raises a toast', async () => {
  const { qc, hooks, shown } = setup();
  answer(500, { error: 'The server said no', code: 'INTERNAL' });
  await assert.rejects(hooks.update.mutateAsync({ postId: 1, watched: true }), { status: 500 });
  assert.equal(qc.getQueryData<PostsPage>(postsWindowOptions(DEFAULT_QUERY, 0).queryKey)?.items[0].watched, false);
  assert.deepEqual(shown(), [['error', 'The server said no']]);
});

test('per-post label and folder changes are covered, and an unreachable server is explained', async () => {
  const { hooks, shown } = setup();
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  await assert.rejects(hooks.setLabel.mutateAsync({ postId: 1, labelId: 1, on: true }), { status: 0 });
  await assert.rejects(hooks.setFolder.mutateAsync({ postId: 1, folderId: 1, on: false }), { status: 0 });
  await assert.rejects(hooks.bulk.mutateAsync({ selector: { ids: [1] }, action: { type: 'watched', value: true } }), { status: 0 });
  // Three failures, one message: identical toasts are shown once.
  assert.deepEqual(shown(), [['error', 'Cannot reach the dashboard server. Is it running?']]);
});

test('different failures are different toasts', async () => {
  const { hooks, shown } = setup();
  answer(409, { error: 'Conflict in the library', code: 'CONFLICT' });
  await assert.rejects(hooks.setLabel.mutateAsync({ postId: 1, labelId: 1, on: true }), { status: 409 });
  answer(404, { error: 'Folder not found', code: 'NOT_FOUND' });
  await assert.rejects(hooks.setFolder.mutateAsync({ postId: 1, folderId: 7, on: true }), { status: 404 });
  assert.deepEqual(shown(), [
    ['error', 'Conflict in the library'],
    ['error', 'Folder not found'],
  ]);
});

test('a mutation marked silent raises no toast, though it still fails', async () => {
  const { qc, shown } = setup();
  const silent = new MutationObserver(qc, {
    mutationFn: () => Promise.reject(new ApiError(409, 'CONFLICT', 'Already exists')),
    meta: { silent: true },
  });
  await assert.rejects(silent.mutate(), { status: 409 });
  assert.deepEqual(shown(), []);
  const loud = new MutationObserver(qc, { mutationFn: () => Promise.reject(new ApiError(409, 'CONFLICT', 'Already exists')) });
  await assert.rejects(loud.mutate(), { status: 409 });
  assert.deepEqual(shown(), [['error', 'Already exists']], 'without the mark it is shown');
});

test('label and folder create/update/delete are silent: their forms show the error where it happened', async () => {
  const { hooks, shown } = setup();
  answer(409, { error: 'A label named "Funny" already exists', code: 'CONFLICT' });
  const failing = [
    assert.rejects(hooks.createLabel.mutateAsync({ name: 'Funny', color: '#ef4444' }), { status: 409 }),
    assert.rejects(hooks.updateLabel.mutateAsync({ id: 1, name: 'Funny' }), { status: 409 }),
    assert.rejects(hooks.deleteLabel.mutateAsync(1), { status: 409 }),
    assert.rejects(hooks.createFolder.mutateAsync({ name: 'Trips' }), { status: 409 }),
    assert.rejects(hooks.updateFolder.mutateAsync({ id: 1, name: 'Trips' }), { status: 409 }),
    assert.rejects(hooks.deleteFolder.mutateAsync(1), { status: 409 }),
  ];
  await Promise.all(failing);
  assert.deepEqual(shown(), []);
});

test('upload, commit and discard of an import are silent: the import page shows the error in its own box', async () => {
  const { hooks, shown } = setup();
  answer(409, { error: 'Import 3 is not staged', code: 'CONFLICT' });
  await Promise.all([
    assert.rejects(hooks.commitImport.mutateAsync(3), { status: 409 }),
    assert.rejects(hooks.discardImport.mutateAsync(3), { status: 409 }),
  ]);
  // The upload goes out as an XMLHttpRequest (for its progress), here one that is refused.
  globalThis.XMLHttpRequest = class {
    upload = {};
    responseType = '';
    status = 422;
    statusText = 'Unprocessable Entity';
    responseText = JSON.stringify({ error: 'This does not look like an Instagram saved_posts export', code: 'EXPORT_FORMAT' });
    onload: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    send() {
      queueMicrotask(() => this.onload?.());
    }
  } as unknown as typeof XMLHttpRequest;
  await assert.rejects(hooks.uploadImport.mutateAsync({ files: [new File(['{}'], 'x.json')] }), {
    status: 422,
    code: 'EXPORT_FORMAT',
  });
  assert.deepEqual(shown(), []);
});

test('a committed import refetches everything the library shows: lists and their snapshots, counts and the import history', async () => {
  const { qc, hooks } = setup();
  qc.setQueryData(queryKeys.counts, { total: 1 });
  qc.setQueryData(queryKeys.imports, []);
  qc.setQueryData([...queryKeys.post, 'sc1'], { id: 1 });
  qc.setQueryData(postIdsOptions(DEFAULT_QUERY).queryKey, { ids: [1] });
  const keys = [
    postIdsOptions(DEFAULT_QUERY).queryKey,
    postsWindowOptions(DEFAULT_QUERY, 0).queryKey,
    queryKeys.counts,
    queryKeys.imports,
    [...queryKeys.post, 'sc1'],
  ];
  for (const key of keys) assert.equal(qc.getQueryState(key)?.isInvalidated, false, `${key} starts fresh`);

  answer(200, { importId: 3, added: 2, markedRemoved: 0, restored: 0 } satisfies Partial<ImportResult>);
  await hooks.commitImport.mutateAsync(3);
  for (const key of keys) assert.equal(qc.getQueryState(key)?.isInvalidated, true, `${key} is marked out of date`);
});

test('successful requests and failed reads raise no toast', async () => {
  const { qc, hooks, shown } = setup();
  answer(200, { affected: 3 });
  await hooks.bulk.mutateAsync({ selector: { ids: [1] }, action: { type: 'watched', value: true } });
  await assert.rejects(
    qc.fetchQuery({ queryKey: ['labels'], queryFn: () => Promise.reject(new ApiError(500, 'INTERNAL', 'Could not list')), retry: false }),
    { status: 500 },
  );
  assert.deepEqual(shown(), []);
});

test('a LOCKED failure raises no toast, silent or not: the lock screen says it all', async () => {
  const { hooks, shown } = setup();
  answer(401, { error: 'The dashboard is locked.', code: 'LOCKED' });
  await assert.rejects(hooks.bulk.mutateAsync({ selector: { ids: [1] }, action: { type: 'watched', value: true } }), {
    status: 401,
    code: 'LOCKED',
  });
  await assert.rejects(hooks.createLabel.mutateAsync({ name: 'Funny', color: '#ef4444' }), { code: 'LOCKED' });
  assert.deepEqual(shown(), []);
  // A wrong password is a 401 too, but not LOCKED: its form shows it, and a form that did not would raise the toast.
  answer(401, { error: "That password isn't right.", code: 'BAD_PASSWORD' });
  await assert.rejects(hooks.bulk.mutateAsync({ selector: { ids: [1] }, action: { type: 'watched', value: true } }), { code: 'BAD_PASSWORD' });
  assert.deepEqual(shown(), [['error', "That password isn't right."]]);
});

test('a LOCKED read is not tried again', async () => {
  const { qc } = setup();
  let tries = 0;
  await assert.rejects(
    qc.fetchQuery({
      queryKey: ['locked-read'],
      queryFn: () => {
        tries += 1;
        return Promise.reject(new ApiError(401, 'LOCKED', 'The dashboard is locked.'));
      },
    }),
    { code: 'LOCKED' },
  );
  assert.equal(tries, 1);
});

test('a failure with no message gets a plain one', () => {
  assert.equal(errorMessage(new Error('Boom')), 'Boom');
  assert.equal(errorMessage(new Error('')), 'Something went wrong.');
  assert.equal(errorMessage('just a string'), 'Something went wrong.');
  assert.equal(errorMessage(undefined), 'Something went wrong.');
});

test('a gateway failure with no server message (the dev proxy with the API stopped) says the server is unreachable', () => {
  const unreachable = 'Cannot reach the dashboard server. Is it running?';
  for (const status of [502, 503, 504]) assert.equal(errorMessage(new ApiError(status, 'HTTP_ERROR', 'Bad Gateway')), unreachable);
  // A message the server wrote is always kept, and so is a plain 500.
  assert.equal(errorMessage(new ApiError(502, 'INTERNAL', 'Upstream said no')), 'Upstream said no');
  assert.equal(errorMessage(new ApiError(500, 'HTTP_ERROR', 'Request failed (500)')), 'Request failed (500)');
});

test('requests go out even when the browser says it is offline: the server is on this machine', async () => {
  const { qc } = setup();
  onlineManager.setOnline(false);
  try {
    // A query and a mutation that take every option from the client's defaults, as the app's do.
    const read = await Promise.race([
      qc.fetchQuery({ queryKey: ['offline-read'], queryFn: async () => 'read' }),
      new Promise((resolve) => setTimeout(resolve, 200, 'paused')),
    ]);
    assert.equal(read, 'read');
    const write = new MutationObserver(qc, { mutationFn: async () => 'written' });
    const written = await Promise.race([write.mutate(), new Promise((resolve) => setTimeout(resolve, 200, 'paused'))]);
    assert.equal(written, 'written');
  } finally {
    onlineManager.setOnline(true);
  }
});
