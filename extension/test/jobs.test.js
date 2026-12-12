import assert from 'node:assert/strict';
import { test } from 'node:test';
import { igFetch, igUserIdOnly } from '../lib/igFetch.js';
import { createJobRunner } from '../lib/jobs.js';
import { createFakeChrome, deferred, flush } from './support/fakes.js';

const PATH = '/api/v1/feed/saved/posts/?count=50';
const RESPONSE = { status: 200, finalUrl: `https://www.instagram.com${PATH}`, redirected: false, contentType: 'application/json', body: '{}' };
const ANSWER = { response: RESPONSE, igUserId: '4242' };
const igTab = (id, status = 'complete', url = 'https://www.instagram.com/') => ({ id, url, status });

/** A fake Chrome whose injected igFetch answers ANSWER and igUserIdOnly answers '4242'. */
function setup({ tabs = [], answer = () => ANSWER, ...options } = {}) {
  const fake = createFakeChrome({
    tabs,
    execute: (injection) => (injection.func === igUserIdOnly ? '4242' : answer(injection)),
    ...options,
  });
  return { ...fake, runner: createJobRunner({ chrome: fake.chrome, timeoutMs: options.timeoutMs ?? 1000 }) };
}

test('a job runs igFetch in an open, loaded Instagram tab and hands back its answer', async () => {
  const { runner, calls } = setup({ tabs: [{ id: 3, url: 'https://example.com/', status: 'complete' }, igTab(5, 'loading'), igTab(8)] });
  assert.deepEqual(await runner.run(PATH), ANSWER);
  assert.deepEqual(calls.query, [{ url: 'https://www.instagram.com/*' }]);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.execute.length, 1);
  const [injection] = calls.execute;
  assert.deepEqual(injection.target, { tabId: 8 });
  assert.equal(injection.func, igFetch);
  assert.deepEqual(injection.args, [PATH]);
  assert.deepEqual(calls.update, []); // the user's own tab is left as it is
});

test('the tab PostShelf Bridge opened is preferred over other Instagram tabs', async () => {
  const { runner, calls, chrome } = setup({ tabs: [igTab(4), igTab(9)] });
  await chrome.storage.session.set({ igTabId: 9 });
  await runner.run(PATH);
  assert.deepEqual(calls.execute[0].target, { tabId: 9 });
});

test('with no Instagram tab, a pinned background tab is opened, awaited and kept from being discarded', async () => {
  const { runner, calls, chrome, tabs } = setup({ tabs: [{ id: 3, url: 'https://example.com/', status: 'complete' }] });
  const order = [];
  const { executeScript } = chrome.scripting;
  chrome.scripting.executeScript = (injection) => {
    order.push(`execute:${tabs.find((tab) => tab.id === injection.target.tabId).status}`);
    return executeScript(injection);
  };
  const { update } = chrome.tabs;
  chrome.tabs.update = (id, props) => {
    order.push('update');
    return update(id, props);
  };
  assert.deepEqual(await runner.run(PATH), ANSWER);
  assert.deepEqual(calls.create, [{ url: 'https://www.instagram.com/', pinned: true, active: false }]);
  const opened = tabs.at(-1).id;
  assert.deepEqual(calls.update, [[opened, { autoDiscardable: false }]]);
  assert.deepEqual(order, ['update', 'execute:complete']);
  assert.deepEqual(await chrome.storage.session.get('igTabId'), { igTabId: opened });

  // The next job reuses it.
  await runner.run(PATH);
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.execute[1].target, { tabId: opened });
});

test('its own tab still loading is waited for, not opened a second time', async () => {
  const { runner, calls, chrome, finishLoading } = setup({ tabs: [igTab(9, 'loading')] });
  await chrome.storage.session.set({ igTabId: 9 });
  const job = runner.run(PATH);
  await flush();
  assert.equal(calls.execute.length, 0);
  finishLoading(9);
  assert.deepEqual(await job, ANSWER);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(calls.execute[0].target, { tabId: 9 });
  assert.deepEqual(calls.update, [[9, { autoDiscardable: false }]]);
});

test('a tab that cannot be opened, or never finishes loading, answers no_tab', async () => {
  const stuck = setup({ loadTabs: false, timeoutMs: 20 });
  const outcome = await stuck.runner.run(PATH);
  assert.equal(outcome.error, 'no_tab');
  assert.equal(typeof outcome.message, 'string');
  assert.equal(stuck.calls.execute.length, 0);
  assert.equal(stuck.chrome.tabs.onUpdated.listeners.size, 0); // the wait cleaned up after itself
  // The next job waits for that same tab again instead of opening another one.
  assert.equal((await stuck.runner.run(PATH)).error, 'no_tab');
  assert.equal(stuck.calls.create.length, 1);

  const refused = setup({ createFails: true });
  assert.equal((await refused.runner.run(PATH)).error, 'no_tab');
  assert.equal(refused.calls.execute.length, 0);
});

test('a disallowed path never touches chrome.tabs or chrome.scripting', async () => {
  const { runner, calls } = setup({ tabs: [igTab(8)] });
  for (const path of ['/api/v1/web/save/1/', '//evil.com/api/v1/feed/saved/posts/', '/api/v1/feed/saved/posts/#x', null]) {
    const outcome = await runner.run(path);
    assert.equal(outcome.error, 'failed', String(path));
    assert.match(outcome.message, /only runs/);
  }
  assert.deepEqual([calls.query, calls.get, calls.create, calls.update, calls.execute], [[], [], [], [], []]);
});

test('an executeScript that never answers gives timeout', async () => {
  const { runner } = setup({ tabs: [igTab(8)], answer: () => new Promise(() => {}), timeoutMs: 20 });
  const outcome = await runner.run(PATH);
  assert.equal(outcome.error, 'timeout');
  assert.equal(typeof outcome.message, 'string');
});

test('an injection that fails or answers something unreadable gives failed', async () => {
  for (const answer of [
    () => {
      throw new Error('Cannot access contents of the page');
    },
    () => undefined,
    () => ({ response: { ...RESPONSE, status: '200' }, igUserId: '1' }),
    () => ({ response: { ...RESPONSE, body: null }, igUserId: '1' }),
    () => ({ igUserId: '1' }),
  ]) {
    const { runner } = setup({ tabs: [igTab(8)], answer });
    assert.equal((await runner.run(PATH)).error, 'failed');
  }
});

test('only the five response fields and the account leave the runner', async () => {
  const { runner } = setup({
    tabs: [igTab(8)],
    answer: () => ({ response: { ...RESPONSE, headers: { 'set-cookie': 'sessionid=1' } }, igUserId: '', cookie: 'x' }),
  });
  assert.deepEqual(await runner.run(PATH), { response: RESPONSE, igUserId: null });
});

test('jobs run one at a time', async () => {
  const first = deferred();
  let answers = 0;
  const { runner, calls } = setup({ tabs: [igTab(8)], answer: () => (answers++ === 0 ? first.promise : ANSWER) });
  const one = runner.run(PATH);
  const two = runner.run('/api/v1/media/1/info/');
  await flush();
  assert.equal(calls.execute.length, 1);
  first.resolve(ANSWER);
  assert.deepEqual(await one, ANSWER);
  assert.deepEqual(await two, ANSWER);
  assert.deepEqual(
    calls.execute.map((injection) => injection.args[0]),
    [PATH, '/api/v1/media/1/info/'],
  );
});

test('peekUserId reads ds_user_id from an open tab and never opens one', async () => {
  const none = setup();
  assert.equal(await none.runner.peekUserId(), null);
  assert.deepEqual(await none.runner.peek(), { tabReady: false, igUserId: null });
  assert.equal(none.calls.create.length, 0);
  assert.equal(none.calls.execute.length, 0);

  const open = setup({ tabs: [igTab(8)] });
  assert.equal(await open.runner.peekUserId(), '4242');
  assert.deepEqual(await open.runner.peek(), { tabReady: true, igUserId: '4242' });
  assert.equal(open.calls.execute[0].func, igUserIdOnly);
  assert.deepEqual(open.calls.execute[0].target, { tabId: 8 });
  assert.equal(open.calls.execute[0].args, undefined);
  assert.equal(open.calls.create.length, 0);
});

test('a tab that cannot be read peeks as not ready', async () => {
  const broken = createFakeChrome({
    tabs: [igTab(8)],
    execute: () => {
      throw new Error('Frame with ID 0 is showing error page');
    },
  });
  const peeking = createJobRunner({ chrome: broken.chrome, timeoutMs: 20 });
  assert.deepEqual(await peeking.peek(), { tabReady: false, igUserId: null });

  const frozen = createFakeChrome({ tabs: [igTab(8)], execute: () => new Promise(() => {}) });
  const waiting = createJobRunner({ chrome: frozen.chrome, timeoutMs: 20 });
  assert.deepEqual(await waiting.peek(), { tabReady: false, igUserId: null });
});
