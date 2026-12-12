import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { createToasts } from './toasts.ts';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

const messages = (toasts: ReturnType<typeof createToasts>) => toasts.getSnapshot().map((t) => [t.kind, t.message]);

test('a toast shows at once and goes away by itself after a few seconds', () => {
  const toasts = createToasts();
  toasts.info('Updated 619 posts');
  assert.deepEqual(messages(toasts), [['info', 'Updated 619 posts']]);
  mock.timers.tick(3_900);
  assert.equal(toasts.getSnapshot().length, 1, 'still there just before four seconds');
  mock.timers.tick(200);
  assert.deepEqual(messages(toasts), []);
});

test('an error stays a little longer than a confirmation', () => {
  const toasts = createToasts();
  toasts.error('Label not found');
  toasts.info('Updated 2 posts');
  mock.timers.tick(4_100);
  assert.deepEqual(messages(toasts), [['error', 'Label not found']]);
  mock.timers.tick(2_000);
  assert.deepEqual(messages(toasts), []);
});

test('a toast with a link carries it, and stays long enough to use it', () => {
  const toasts = createToasts();
  toasts.info("1 note couldn't be saved: @chef_ali. Open the post to retry.", { label: 'Open', to: '/p/1' });
  assert.deepEqual(toasts.getSnapshot()[0].action, { label: 'Open', to: '/p/1' });
  mock.timers.tick(9_900);
  assert.equal(toasts.getSnapshot().length, 1, 'still there just before ten seconds');
  mock.timers.tick(200);
  assert.deepEqual(messages(toasts), []);
  toasts.info('Updated 2 posts');
  assert.equal(toasts.getSnapshot()[0].action, undefined, 'a plain toast has none');
});

test('a notice is its own kind, and stays as long as a toast with a link: it comes as the app is still opening', () => {
  const toasts = createToasts();
  toasts.notice('2 unsaved notes kept in this browser were deleted when the password lock turned on.');
  toasts.info('2 unsaved notes kept in this browser were deleted when the password lock turned on.');
  assert.deepEqual(messages(toasts).map(([kind]) => kind), ['notice', 'info'], 'not a confirmation: no copy of it either');
  mock.timers.tick(9_900);
  assert.deepEqual(messages(toasts).map(([kind]) => kind), ['notice'], 'still there just before ten seconds');
  mock.timers.tick(200);
  assert.deepEqual(messages(toasts), []);
});

test('dismissing removes one toast and leaves the others', () => {
  const toasts = createToasts();
  const first = toasts.info('one');
  toasts.info('two');
  toasts.dismiss(first);
  assert.deepEqual(messages(toasts), [['info', 'two']]);
  toasts.dismiss(first);
  assert.deepEqual(messages(toasts), [['info', 'two']], 'dismissing it again is harmless');
});

test('the same message shown again restarts its time instead of stacking up', () => {
  const toasts = createToasts();
  const id = toasts.error('Cannot reach the dashboard server. Is it running?');
  mock.timers.tick(4_000);
  assert.equal(toasts.error('Cannot reach the dashboard server. Is it running?'), id);
  mock.timers.tick(4_000);
  assert.equal(toasts.getSnapshot().length, 1, 'restarted, so it outlives the first timer');
  mock.timers.tick(2_100);
  assert.deepEqual(messages(toasts), []);
  // The same words as a different kind are a different toast.
  toasts.error('same');
  toasts.info('same');
  assert.deepEqual(messages(toasts), [['error', 'same'], ['info', 'same']]);
});

test('a held toast outlives its time, a repeat of its message does not end it, and release restarts the clock', () => {
  const toasts = createToasts();
  const id = toasts.error('Could not save: the dashboard server stopped.');
  mock.timers.tick(5_000);
  toasts.hold(id);
  mock.timers.tick(30_000);
  assert.equal(toasts.getSnapshot().length, 1, 'held well past its six seconds');
  assert.equal(toasts.error('Could not save: the dashboard server stopped.'), id);
  mock.timers.tick(30_000);
  assert.equal(toasts.getSnapshot().length, 1, 'the repeat did not start a timer under the pointer');
  toasts.release(id);
  mock.timers.tick(5_900);
  assert.equal(toasts.getSnapshot().length, 1, 'a full six seconds again from the release, not what was left');
  mock.timers.tick(200);
  assert.deepEqual(messages(toasts), []);
});

test('a toast held by the pointer and by focus stays until both have let go', () => {
  const toasts = createToasts();
  const id = toasts.info('Updated 3 posts');
  toasts.hold(id); // the pointer
  toasts.hold(id); // focus, on its Dismiss button
  toasts.release(id); // the pointer moves away
  mock.timers.tick(10_000);
  assert.equal(toasts.getSnapshot().length, 1, 'focus still holds it');
  toasts.release(id);
  mock.timers.tick(4_100);
  assert.deepEqual(messages(toasts), []);
  toasts.release(id);
  toasts.release(99);
  assert.deepEqual(messages(toasts), [], 'releasing what is not held is harmless');
});

test('a hold on a toast that is not on screen is ignored, so it cannot stick to the next toast given that id', () => {
  const toasts = createToasts();
  toasts.hold(1); // a stale handler, before any toast: ids start at 1
  const id = toasts.info('Updated 3 posts');
  assert.equal(id, 1);
  mock.timers.tick(4_100);
  assert.deepEqual(messages(toasts), []);
});

test('only the newest few are kept', () => {
  const toasts = createToasts();
  for (let n = 1; n <= 6; n++) toasts.info(`toast ${n}`);
  assert.deepEqual(messages(toasts).map(([, m]) => m), ['toast 3', 'toast 4', 'toast 5', 'toast 6']);
  mock.timers.tick(4_100);
  assert.deepEqual(messages(toasts), [], 'the pushed-out ones leave no timers behind to fire later');
});

test('subscribers hear about every change, and the snapshot only changes when the list does', () => {
  const toasts = createToasts();
  let heard = 0;
  const unsubscribe = toasts.subscribe(() => heard++);
  const empty = toasts.getSnapshot();
  assert.equal(toasts.getSnapshot(), empty, 'stable between changes');
  toasts.dismiss(99);
  assert.equal(heard, 0, 'dismissing nothing is not a change');
  const id = toasts.info('hello');
  assert.equal(heard, 1);
  assert.notEqual(toasts.getSnapshot(), empty);
  toasts.info('hello');
  assert.equal(heard, 1, 'a repeat only restarts the timer');
  toasts.dismiss(id);
  assert.equal(heard, 2);
  unsubscribe();
  toasts.info('nobody listens');
  assert.equal(heard, 2);
});

test('clear takes every toast down at once, and their timers with them', () => {
  const toasts = createToasts();
  let heard = 0;
  toasts.subscribe(() => heard++);
  toasts.info("2 notes couldn't be saved: @baker and @cook. Open the posts to retry.", { label: 'Open', to: '/p/1' });
  toasts.error('Label not found');
  heard = 0;
  toasts.clear();
  assert.deepEqual(messages(toasts), []);
  assert.equal(heard, 1);
  toasts.clear();
  assert.equal(heard, 1, 'nothing to clear: nothing heard');
  mock.timers.tick(20_000); // the timers of the toasts that went must not fire into a new one
  toasts.info('after');
  assert.deepEqual(messages(toasts), [['info', 'after']]);
});

test('the dismiss timers never keep the process alive', () => {
  mock.timers.reset(); // real timers, wrapped so the test can look at them
  const realSetTimeout = globalThis.setTimeout;
  const made: ReturnType<typeof setTimeout>[] = [];
  const spy = mock.method(globalThis, 'setTimeout', ((...args: Parameters<typeof setTimeout>) => {
    const timer = realSetTimeout(...args);
    made.push(timer);
    return timer;
  }) as typeof setTimeout);
  const toasts = createToasts();
  try {
    toasts.info('one');
    toasts.error('two');
    assert.equal(made.length, 2);
    for (const timer of made) assert.equal(timer.hasRef(), false);
  } finally {
    spy.mock.restore();
    for (const toast of toasts.getSnapshot()) toasts.dismiss(toast.id);
  }
});
