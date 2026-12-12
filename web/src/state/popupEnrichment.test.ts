import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnrichRunner, needsEnrichment } from './popupEnrichment.ts';

test('opening a post asks Instagram when it was never asked, or answered without a thumbnail; never for an unavailable post', () => {
  assert.equal(needsEnrichment({ igStatus: 'unknown', thumbVersion: null }), true);
  assert.equal(needsEnrichment({ igStatus: 'unknown', thumbVersion: 1761400000 }), true);
  assert.equal(needsEnrichment({ igStatus: 'ok', thumbVersion: null }), true);
  assert.equal(needsEnrichment({ igStatus: 'ok', thumbVersion: 1761400000 }), false);
  assert.equal(needsEnrichment({ igStatus: 'unavailable', thumbVersion: null }), false);
  assert.equal(needsEnrichment({ igStatus: 'unavailable', thumbVersion: 1761400000 }), false);
});

/** A stand-in for the enrich request: each call waits until the test answers it, or until its signal aborts. */
function fakeEnrich() {
  const calls: { postId: number; signal: AbortSignal; done: boolean; answer(ok: boolean): void }[] = [];
  const send = (postId: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const call = {
        postId,
        signal,
        done: false,
        answer(ok: boolean) {
          call.done = true;
          if (ok) resolve();
          else reject(new Error('409: Waiting on Instagram…'));
        },
      };
      calls.push(call);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  const inFlight = () => calls.filter((c) => !c.done && !c.signal.aborted).map((c) => c.postId);
  return { calls, send, inFlight };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('stepping through posts keeps one ask in flight: showing another post aborts the one before', async () => {
  const api = fakeEnrich();
  const runner = createEnrichRunner(api.send);
  runner.show(1, true);
  assert.deepEqual(api.inFlight(), [1]);
  runner.show(2, true);
  assert.equal(api.calls[0].signal.aborted, true, 'the post stepped away from gives up its ask');
  assert.deepEqual(api.inFlight(), [2]);
  runner.show(null, false); // the next post is loading
  assert.equal(api.calls[1].signal.aborted, true);
  assert.deepEqual(api.inFlight(), []);
  runner.show(3, true);
  runner.show(4, true);
  runner.show(5, true);
  assert.deepEqual(api.inFlight(), [5], 'quick steps never pile up requests');
  runner.close();
  assert.deepEqual(api.inFlight(), [], 'closing the popup gives up the last one');
  await settle(); // the aborted asks end quietly: an unhandled rejection would fail this test
});

test('each post is asked once per open; one given up before its answer is asked again when shown again', async () => {
  const api = fakeEnrich();
  const runner = createEnrichRunner(api.send);
  runner.show(1, true);
  api.calls[0].answer(false); // refused (409): silent, and not asked again in this open
  await settle();
  runner.show(1, true);
  assert.equal(api.calls.length, 1);

  runner.show(2, true);
  runner.show(3, true); // aborts 2 before it was answered
  runner.show(2, true);
  assert.deepEqual(
    api.calls.map((c) => c.postId),
    [1, 2, 3, 2],
  );
  assert.deepEqual(api.inFlight(), [2]);
  api.calls[3].answer(true);
  await settle();
  runner.show(2, true);
  assert.equal(api.calls.length, 4, 'answered once is enough');
});

test('a post that needs nothing is not asked, and the same post shown again while its ask runs is left alone', () => {
  const api = fakeEnrich();
  const runner = createEnrichRunner(api.send);
  runner.show(1, false);
  assert.equal(api.calls.length, 0);
  runner.show(2, true);
  runner.show(2, true);
  runner.show(2, false); // its answer arrived by the live update first
  assert.equal(api.calls.length, 1);
  assert.deepEqual(api.inFlight(), [2]);
  runner.close();
});
