import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { savedFeedPath } from '../src/instagram/feed.ts';
import { cursorOf, drive, GARBLED, harness, STUCK, syncRow, wait } from './support/syncHarness.ts';

// The saved-posts sync across a server restart: a new sync over the same database (the harness's `reuse`). A sync
// that stopped itself at a second stuck cursor stays stopped until the user asks again; one that stopped at a failing
// top page goes on when PostShelf Bridge connects. Nothing here reaches Instagram or its CDN.

const STUCK_DEEP = {
  feed: { '': { codes: ['TopPost1'], next: 'deep' } },
  answer: (path: string) => (cursorOf(path) === 'deep' ? STUCK(path) : undefined),
};

/** A sync stopped at a second stuck cursor (`deep`), then the server restarting with PostShelf Bridge not yet connected. */
async function stuckThenRestarted(t: TestContext) {
  const first = await harness(t, STUCK_DEEP);
  first.sync.start();
  await drive(first.clock, () => first.sync.status().error !== null);
  const words = first.sync.status().error;
  assert.match(words ?? '', /stopped answering/);
  first.close();
  const second = await harness(t, { ...STUCK_DEEP, reuse: first, connected: false });
  return { s: second, words };
}

for (const action of ['runNow', 'start'] as const)
  test(`a sync stopped at a second stuck cursor stays stopped across a restart until ${action === 'runNow' ? 'Sync now' : 'Start'}`, async (t) => {
    const { s, words } = await stuckThenRestarted(t);
    const stopped = s.sync.status();
    assert.equal(stopped.state, 'idle', 'stopped, not waiting for PostShelf Bridge');
    assert.equal(stopped.enabled, true);
    assert.equal(stopped.error, words);
    assert.equal(stopped.fullPassCompletedAt, null);

    s.connect();
    await wait(s.clock, 60);
    s.disconnect();
    s.connect();
    s.pacer.pause();
    s.pacer.resume();
    await wait(s.clock, 900);
    assert.deepEqual(s.jobs, [], 'neither PostShelf Bridge connecting nor Resume wakes it');
    assert.equal(s.sync.status().state, 'idle');

    s.sync[action]();
    const woken = s.sync.status();
    assert.equal(woken.state, 'running');
    assert.equal(woken.mode, 'full');
    assert.equal(woken.error, null, 'the stored reason is cleared');
    assert.equal(syncRow(s.db).error, null);
    await drive(s.clock, () => s.jobs.length === 1);
    assert.deepEqual(s.jobs, [savedFeedPath('deep')], 'it goes on from where it stopped');
  });

test('a sync stopped at a failing first page goes on when PostShelf Bridge connects after a restart', async (t) => {
  const first = await harness(t, { feed: {}, answer: GARBLED });
  first.sync.start();
  await drive(first.clock, () => first.sync.status().error !== null);
  assert.match(first.sync.status().error ?? '', /first page/);
  first.close();

  const second = await harness(t, { feed: { '': { codes: [], next: null, more: false } }, reuse: first, connected: false });
  assert.equal(second.sync.status().waitingFor, 'bridge');
  await wait(second.clock, 60);
  assert.deepEqual(second.jobs, []);
  second.connect();
  await drive(second.clock, () => syncRow(second.db).full_pass_completed_at !== null);
  assert.deepEqual(second.jobs, [savedFeedPath(null)]);
  assert.equal(syncRow(second.db).error, null, 'a page that answers clears the reason');
});
