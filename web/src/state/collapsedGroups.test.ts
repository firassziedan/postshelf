import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCollapsedGroups } from './collapsedGroups.ts';

// Which groups are collapsed (G5): remembered per grouping in localStorage, guarded as the app's other per-browser
// settings. Group keys name accounts and days, which is library data: on disk only while the lock is known to be off,
// as note drafts are (A1, A14b), and forgotten from memory when the page locks (A14).

/** A Map behind the Storage methods the store uses. */
function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    },
  };
}

test('collapsed keys are remembered per grouping, and read back by a new page while the lock is off', () => {
  const { map, storage } = fakeStorage();
  const store = createCollapsedGroups(() => storage);
  store.lockIs(false);
  assert.deepEqual([...store.get('saved_month')], []);
  assert.deepEqual([...store.toggle('saved_month', '2026-10')], ['2026-10']);
  assert.deepEqual([...store.toggle('saved_month', '')], ['2026-10', '']);
  store.toggle('account', 'nasa');
  assert.deepEqual(JSON.parse(map.get('libraryCollapsed:saved_month') ?? ''), ['2026-10', '']);
  assert.deepEqual(JSON.parse(map.get('libraryCollapsed:account') ?? ''), ['nasa']);

  const reloaded = createCollapsedGroups(() => storage);
  reloaded.lockIs(false);
  assert.deepEqual([...reloaded.get('saved_month')], ['2026-10', '']);
  assert.deepEqual([...reloaded.get('account')], ['nasa']);
  assert.deepEqual([...reloaded.get('type')], []);

  // Expanding the last collapsed group leaves nothing behind.
  reloaded.toggle('account', 'nasa');
  assert.equal(map.has('libraryCollapsed:account'), false);
});

test('blocked, full or damaged storage never stops collapsing: the choice then lasts the visit', () => {
  const blocked = createCollapsedGroups(() => {
    throw new Error('SecurityError');
  });
  blocked.lockIs(false);
  assert.deepEqual([...blocked.toggle('type', 'reel')], ['reel']);
  assert.deepEqual([...blocked.get('type')], ['reel']);

  const { storage } = fakeStorage({
    'libraryCollapsed:type': '{"not":"a list"}',
    'libraryCollapsed:watched': '[1, "watched", null]',
    'libraryCollapsed:status': 'not json',
  });
  const damaged = createCollapsedGroups(() => storage);
  damaged.lockIs(false);
  assert.deepEqual([...damaged.get('type')], []);
  assert.deepEqual([...damaged.get('watched')], ['watched']);
  assert.deepEqual([...damaged.get('status')], []);
  const full = createCollapsedGroups(() => ({
    ...storage,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  }));
  full.lockIs(false);
  assert.deepEqual([...full.toggle('saved_year', '2025')], ['2025']);
});

test('while the lock is on (or not known yet) nothing is written, and what was on disk is deleted', () => {
  const { map, storage } = fakeStorage({ 'libraryCollapsed:account': '["nasa"]', theme: 'dark' });
  const store = createCollapsedGroups(() => storage);
  // Not known yet: nothing read from disk, nothing written.
  store.toggle('saved_day', '2026-10-27');
  assert.equal(map.has('libraryCollapsed:saved_day'), false);
  store.lockIs(true);
  assert.equal(map.has('libraryCollapsed:account'), false);
  assert.equal(map.get('theme'), 'dark');
  // Still collapsed for this visit, in memory.
  assert.deepEqual([...store.get('saved_day')], ['2026-10-27']);
  store.toggle('account', 'nasa');
  assert.equal(map.has('libraryCollapsed:account'), false);

  // The lock turned off: from then on the choice is kept again, with what is in memory now.
  store.lockIs(false);
  store.toggle('type', 'reel');
  assert.deepEqual(JSON.parse(map.get('libraryCollapsed:type') ?? ''), ['reel']);
});

test('the page locking forgets every collapsed key it holds in memory', () => {
  const { storage } = fakeStorage();
  const store = createCollapsedGroups(() => storage);
  store.lockIs(true);
  store.toggle('account', 'nasa');
  store.clear();
  assert.deepEqual([...store.get('account')], []);
});
