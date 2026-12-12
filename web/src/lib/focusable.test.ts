import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPickerButton, tabbable } from './focusable.ts';

// The focus look-ups against stand-ins for the page: an element says whether it is disabled, its tabIndex and
// whether it is drawn, and the root hands back what its selector would match.

type Fake = { name: string; disabled?: boolean; tabIndex: number; drawn: boolean };
const el = (name: string, over: Partial<Fake> = {}): Fake => ({ name, tabIndex: 0, drawn: true, ...over });
const asElement = (fake: Fake) => ({
  name: fake.name,
  tabIndex: fake.tabIndex,
  matches: (selector: string) => selector === ':disabled' && fake.disabled === true,
  getClientRects: () => (fake.drawn ? [{}] : []),
});

const rootOf = (items: Fake[], picker: unknown = null) => {
  const asked: string[] = [];
  const root = {
    querySelectorAll: (selector: string) => (asked.push(selector), items.map(asElement)),
    querySelector: (selector: string) => (asked.push(selector), picker),
  };
  return { root: root as unknown as HTMLElement, asked };
};
const names = (found: HTMLElement[]) => found.map((x) => (x as unknown as { name: string }).name);

test('tabbable keeps the controls in page order that Tab can reach, a frame and a player with controls among them', () => {
  const { root, asked } = rootOf([el('close'), el('frame'), el('video'), el('note')]);
  assert.deepEqual(names(tabbable(root)), ['close', 'frame', 'video', 'note']);
  assert.deepEqual(asked, ['button, input, select, textarea, a[href], iframe, video[controls]']);
});

test('tabbable leaves out what is disabled, what is taken out of the tab order, and what is not drawn', () => {
  const { root } = rootOf([
    el('prev', { disabled: true }),
    el('frame-inside', { tabIndex: -1 }),
    el('thumb-bar-on-a-mac', { drawn: false }),
    el('next'),
  ]);
  assert.deepEqual(names(tabbable(root)), ['next']);
});

test('tabbable of no root is an empty list', () => {
  assert.deepEqual(tabbable(null), []);
});

test('openPickerButton finds the expanded picker button inside the root, and nothing without a root', () => {
  const button = { name: 'labels' };
  const { root, asked } = rootOf([], button);
  assert.equal(openPickerButton(root), button);
  assert.deepEqual(asked, ['[aria-haspopup="dialog"][aria-expanded="true"]']);
  assert.equal(openPickerButton(rootOf([], null).root), null);
  assert.equal(openPickerButton(null), null);
});
