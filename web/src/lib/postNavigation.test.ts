import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyIgnored, neighborIds, popupKeyAction, popupKeyPhase } from './postNavigation.ts';

test('neighborIds', () => {
  assert.deepEqual(neighborIds([5, 9, 2], 9), { prev: 5, next: 2, index: 1 });
  assert.deepEqual(neighborIds([5, 9, 2], 5), { prev: null, next: 9, index: 0 });
  assert.deepEqual(neighborIds([5, 9, 2], 2), { prev: 9, next: null, index: 2 });
  assert.deepEqual(neighborIds([5, 9, 2], 7), { prev: null, next: null, index: null });
  assert.deepEqual(neighborIds([], 7), { prev: null, next: null, index: null });
});

test('a list of one post has no neighbours but a position', () => {
  assert.deepEqual(neighborIds([4], 4), { prev: null, next: null, index: 0 });
});

test('popupKeyAction', () => {
  const k = (key: string, o: Partial<{ defaultPrevented: boolean; targetIsEditable: boolean; popoverOpen: boolean }> = {}) =>
    popupKeyAction({ key, defaultPrevented: false, targetIsEditable: false, popoverOpen: false, ...o });
  assert.equal(k('ArrowRight'), 'next'); assert.equal(k('ArrowLeft'), 'prev');
  assert.equal(k('w'), 'toggleWatched'); assert.equal(k('W'), 'toggleWatched');
  assert.equal(k('ArrowRight', { targetIsEditable: true }), null);
  assert.equal(k('w', { targetIsEditable: true }), null);
  assert.equal(k('ArrowRight', { popoverOpen: true }), null);
  assert.equal(k('Escape'), 'close'); assert.equal(k('Escape', { targetIsEditable: true }), 'close');
  assert.equal(k('Escape', { defaultPrevented: true }), null);
  assert.equal(k('x'), null);
});

test('a key someone else already used is left alone, and so are the keys the popup has no use for', () => {
  const k = (key: string, defaultPrevented = false) =>
    popupKeyAction({ key, defaultPrevented, targetIsEditable: false, popoverOpen: false });
  for (const key of ['ArrowLeft', 'ArrowRight', 'w', 'W']) assert.equal(k(key, true), null, key);
  for (const key of ['ArrowUp', 'ArrowDown', 'Enter', ' ', 'Tab', 'a', 'Home']) assert.equal(k(key), null, key);
});

test('a picker that is open keeps every key but Escape, which closes the popup only if the picker did not take it', () => {
  const k = (key: string, defaultPrevented: boolean) =>
    popupKeyAction({ key, defaultPrevented, targetIsEditable: false, popoverOpen: true });
  for (const key of ['ArrowLeft', 'ArrowRight', 'w', 'W']) assert.equal(k(key, false), null, key);
  assert.equal(k('Escape', true), null);
  assert.equal(k('Escape', false), 'close');
});

test('W is also found by its place on the keyboard, for layouts that type another letter there (Arabic)', () => {
  const k = (over: Partial<Parameters<typeof popupKeyAction>[0]>) =>
    popupKeyAction({ key: 'ص', code: 'KeyW', defaultPrevented: false, targetIsEditable: false, popoverOpen: false, ...over });
  assert.equal(k({}), 'toggleWatched');
  assert.equal(k({ key: 'w', code: 'KeyW' }), 'toggleWatched', 'and a Latin layout is still fine');
  assert.equal(k({ code: 'KeyE', key: 'ث' }), null, 'another key of that layout does nothing');
  assert.equal(k({ code: undefined }), null, 'without a code the letter alone decides');
  // The same guards as for the letter itself.
  assert.equal(k({ targetIsEditable: true }), null);
  assert.equal(k({ popoverOpen: true }), null);
  assert.equal(k({ defaultPrevented: true }), null);
});

test('D downloads, by the letter or by its place on the keyboard (Arabic), with the same guards as W', () => {
  const k = (over: Partial<Parameters<typeof popupKeyAction>[0]>) =>
    popupKeyAction({ key: 'd', code: 'KeyD', defaultPrevented: false, targetIsEditable: false, popoverOpen: false, ...over });
  assert.equal(k({}), 'download');
  assert.equal(k({ key: 'D' }), 'download');
  assert.equal(k({ key: 'ي' }), 'download', 'Arabic types ي at D');
  assert.equal(k({ key: 'q', code: 'KeyD' }), null, 'a Latin layout that types another letter there');
  assert.equal(k({ targetIsEditable: true }), null);
  assert.equal(k({ popoverOpen: true }), null);
  assert.equal(k({ defaultPrevented: true }), null);
});

test('W by its place on the keyboard only for non-Latin layouts', () => {
  const k = (key: string, code: string) =>
    popupKeyAction({ key, code, defaultPrevented: false, targetIsEditable: false, popoverOpen: false });
  assert.equal(k('ص', 'KeyW'), 'toggleWatched');
  assert.equal(k('z', 'KeyW'), null); // AZERTY: the key at W's place types z
  assert.equal(k(',', 'KeyW'), null); // Dvorak: it types a comma
  assert.equal(k('w', 'KeyZ'), 'toggleWatched'); // the letter itself, wherever it sits
  assert.equal(k('W', 'KeyZ'), 'toggleWatched');
  // Any printable ASCII character at W's place is a character the layout types on purpose, not a W.
  for (const key of [' ', '~', '1', 'Z', ';']) assert.equal(k(key, 'KeyW'), null, JSON.stringify(key));
  // Other scripts type something else there too.
  for (const key of ['ц', 'ש', 'ว']) assert.equal(k(key, 'KeyW'), 'toggleWatched', key);
});

test('Shift+← and Shift+→ move between the slides of a carousel; the plain arrows still step posts (P14)', () => {
  const k = (key: string, over: Partial<Parameters<typeof popupKeyAction>[0]> = {}) =>
    popupKeyAction({ key, shiftKey: false, defaultPrevented: false, targetIsEditable: false, popoverOpen: false, ...over });
  assert.equal(k('ArrowLeft', { shiftKey: true }), 'prevItem');
  assert.equal(k('ArrowRight', { shiftKey: true }), 'nextItem');
  assert.equal(k('ArrowLeft'), 'prev');
  assert.equal(k('ArrowRight'), 'next');
  assert.equal(k('ArrowRight', { shiftKey: undefined }), 'next', 'no shift reported is no shift');
  // The same guards as the plain arrows: typing (Shift+arrow selects text) and an open picker keep them.
  assert.equal(k('ArrowLeft', { shiftKey: true, targetIsEditable: true }), null);
  assert.equal(k('ArrowRight', { shiftKey: true, popoverOpen: true }), null);
  assert.equal(k('ArrowRight', { shiftKey: true, defaultPrevented: true }), null);
  // Shift changes nothing else: W (typed W) and Escape do what they always do, and the other keys nothing.
  assert.equal(k('W', { shiftKey: true }), 'toggleWatched');
  assert.equal(k('w', { shiftKey: true, targetIsEditable: true }), null);
  assert.equal(k('Escape', { shiftKey: true }), 'close');
  for (const key of ['ArrowUp', 'ArrowDown', ' ', 'Tab', 'Enter']) assert.equal(k(key, { shiftKey: true }), null, key);
});

test('the arrows and W are acted on in the capture phase (before a focused video seeks); Escape in the bubble phase', () => {
  const phaseOf = (key: string, over: Partial<Parameters<typeof popupKeyAction>[0]> = {}) => {
    const action = popupKeyAction({ key, defaultPrevented: false, targetIsEditable: false, popoverOpen: false, ...over });
    assert.ok(action !== null, key);
    return popupKeyPhase(action);
  };
  for (const key of ['ArrowLeft', 'ArrowRight', 'w', 'W']) assert.equal(phaseOf(key), 'capture', key);
  assert.equal(phaseOf('ArrowLeft', { shiftKey: true }), 'capture');
  assert.equal(phaseOf('ArrowRight', { shiftKey: true }), 'capture');
  assert.equal(phaseOf('ص', { code: 'KeyW' }), 'capture');
  // Escape waits for the bubble phase: a name form, a picker or the note field inside the popup sees it first, and a
  // form that keeps it to itself (stopPropagation) never lets it reach the popup.
  assert.equal(phaseOf('Escape'), 'bubble');
  assert.equal(phaseOf('Escape', { targetIsEditable: true }), 'bubble');
  assert.equal(phaseOf('Escape', { shiftKey: true }), 'bubble');
});

test("a viewer leaves alone a held key's repeats, a key being composed and the browser's own shortcuts", () => {
  const plain = { repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false };
  /** A viewer's root that is in use: nothing above it is inert (the veil is tested with shutOut). */
  const root = { closest: () => null };
  assert.equal(keyIgnored(plain, root), false);
  for (const mark of ['repeat', 'isComposing', 'ctrlKey', 'metaKey', 'altKey'] as const)
    assert.equal(keyIgnored({ ...plain, [mark]: true }, root), true, mark);
});
