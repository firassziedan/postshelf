import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { createQueryClient } from '../queryClient.ts';
import { fakeServer, flush, resetHarness } from './testHarness.ts';
import { createPositionSaver, POSITION_SAVE_DELAY_MS, saveTriagePosition, triageResumeOptions } from './triage.ts';

afterEach(() => {
  mock.timers.reset();
  resetHarness();
});

test('the post shown is saved 500 ms after it shows, and only the last of quick steps is', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const sent: number[] = [];
  const saver = createPositionSaver((postId) => {
    sent.push(postId);
    return Promise.resolve();
  });
  assert.equal(POSITION_SAVE_DELAY_MS, 500);
  saver.save(11);
  mock.timers.tick(499);
  assert.deepEqual(sent, []);
  mock.timers.tick(1);
  assert.deepEqual(sent, [11]);

  for (const id of [12, 13, 14]) {
    saver.save(id);
    mock.timers.tick(200);
  }
  assert.deepEqual(sent, [11]);
  mock.timers.tick(300);
  assert.deepEqual(sent, [11, 14], 'one request, for the post the steps ended on');
});

test('leaving saves the post shown at once; cancel drops it; a failed save is not reported', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const sent: number[] = [];
  const saver = createPositionSaver((postId) => {
    sent.push(postId);
    return Promise.reject(new Error('the server is away'));
  });
  saver.save(5);
  saver.flush();
  assert.deepEqual(sent, [5], 'leaving triage right after a step still saves it');
  mock.timers.tick(1000);
  assert.deepEqual(sent, [5], 'and only once');
  saver.flush();
  assert.deepEqual(sent, [5], 'nothing waiting: nothing sent');

  saver.save(6);
  saver.cancel();
  mock.timers.tick(1000);
  saver.flush();
  assert.deepEqual(sent, [5]);
  mock.timers.reset();
  await flush(); // the rejections above are caught, not left unhandled
});

test('saveTriagePosition PUTs the library query (as the URL has it) and the post', async () => {
  const server = fakeServer();
  const saving = saveTriagePosition('labels=3%2C1&view=all', 7);
  await flush();
  assert.deepEqual(server.log(), ['PUT /api/triage/position']);
  server.waiting('PUT', '/api/triage/position').respond(204);
  assert.equal(await saving, undefined);
});

test('the resume point is read with the library query, under one key per filter, and never kept for another visit', async () => {
  const server = fakeServer();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const a = triageResumeOptions({ ...DEFAULT_QUERY, labelIds: [3, 1] });
  const b = triageResumeOptions({ ...DEFAULT_QUERY, labelIds: [1, 3] });
  assert.deepEqual(a.queryKey, b.queryKey, 'labels 3,1 and 1,3 are one filter');
  assert.equal(a.gcTime, 0, 'read afresh each time triage opens');
  const read = qc.fetchQuery(a);
  await flush();
  assert.deepEqual(server.log(), ['GET /api/triage/position?labels=3%2C1']);
  server.waiting('GET', '/api/triage/position').respond(200, null);
  assert.equal(await read, null);
  qc.clear();
});

test('a resume read that fails is not tried again: triage says so at once and starts from the top', async () => {
  const server = fakeServer();
  const qc = createQueryClient({ info() {}, error() {} } as never); // the app's client, which retries a server failure
  let failed = false;
  const read = qc.fetchQuery(triageResumeOptions(DEFAULT_QUERY)).catch(() => (failed = true));
  await flush();
  server.waiting('GET', '/api/triage/position').respond(500, { error: 'The server is unwell', code: 'INTERNAL' });
  await flush();
  assert.equal(failed, true, 'no retry delay before the failure shows');
  assert.deepEqual(server.log(), ['GET /api/triage/position'], 'asked once');
  await read;
  qc.clear();
});
