import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchReturns } from './pageReturns.ts';

// The page going out of sight and showing again (A14), with plain EventTargets for the document and the window.

function page() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const win = new EventTarget();
  const calls: string[] = [];
  const stop = watchReturns({ doc, win }, { hide: () => calls.push('hide'), show: () => calls.push('show') });
  const visibility = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const pageshow = (persisted: boolean) => win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  return { doc, win, calls, stop, visibility, pageshow };
}

test('another tab in front, or the window minimized, hides the page; back in sight, it shows again', () => {
  const p = page();
  p.visibility('hidden');
  assert.deepEqual(p.calls, ['hide']);
  p.visibility('visible');
  assert.deepEqual(p.calls, ['hide', 'show']);
});

test('a page left for the back/forward cache hides; restored from it, it shows again; loaded afresh, nothing', () => {
  const p = page();
  p.win.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(p.calls, ['hide']);
  p.pageshow(true);
  assert.deepEqual(p.calls, ['hide', 'show'], 'restored from the cache');
  p.pageshow(false);
  assert.deepEqual(p.calls, ['hide', 'show'], 'a first load is not a return: the gate reads the status as it mounts');
});

test('once stopped, nothing more is heard', () => {
  const p = page();
  p.stop();
  p.visibility('hidden');
  p.win.dispatchEvent(new Event('pagehide'));
  p.pageshow(true);
  p.visibility('visible');
  assert.deepEqual(p.calls, []);
});
