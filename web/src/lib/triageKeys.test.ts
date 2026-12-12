import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triageKeyAction, triageKeyPhase } from './triageKeys.ts';
import type { TriageAction } from './triageKeys.ts';

type Over = Partial<Parameters<typeof triageKeyAction>[0]>;
const k = (key: string, over: Over = {}) =>
  triageKeyAction({ key, defaultPrevented: false, targetIsEditable: false, popoverOpen: false, shiftKey: false, ...over });

const LETTERS: [string, TriageAction][] = [
  ['w', 'toggleWatched'],
  ['d', 'download'],
  ['l', 'labels'],
  ['f', 'folders'],
  ['n', 'note'],
  ['o', 'open'],
];

test('every key of triage, and what it does', () => {
  assert.equal(k('ArrowLeft'), 'prev');
  assert.equal(k('ArrowRight'), 'next');
  assert.equal(k('ArrowLeft', { shiftKey: true }), 'prevItem');
  assert.equal(k('ArrowRight', { shiftKey: true }), 'nextItem');
  for (const [letter, action] of LETTERS) {
    assert.equal(k(letter), action, letter);
    assert.equal(k(letter.toUpperCase()), action, `${letter.toUpperCase()} (Caps Lock)`);
    assert.equal(k(letter.toUpperCase(), { shiftKey: true }), action, `Shift+${letter}`);
  }
  assert.equal(k('Escape'), 'exit');
});

test('the keys triage has no use for do nothing', () => {
  for (const key of ['x', 'a', 'z', 'ArrowUp', 'ArrowDown', ' ', 'Enter', 'Tab', 'Home', '1', '?', 'F5', 'Dead'])
    assert.equal(k(key), null, JSON.stringify(key));
});

test('while typing (the note, a new label name) every shortcut is left to the field, but Escape still leaves', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', ...LETTERS.flatMap(([letter]) => [letter, letter.toUpperCase()])])
    assert.equal(k(key, { targetIsEditable: true }), null, key);
  assert.equal(k('ArrowLeft', { targetIsEditable: true, shiftKey: true }), null, 'Shift+arrow selects text');
  assert.equal(k('ص', { code: 'KeyW', targetIsEditable: true }), null, 'an Arabic letter is typed, not a shortcut');
  assert.equal(k('Escape', { targetIsEditable: true }), 'exit');
});

test('with a picker (or the key help) open every shortcut is left to it; Escape leaves only if the picker did not take it', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', ...LETTERS.map(([letter]) => letter)])
    assert.equal(k(key, { popoverOpen: true }), null, key);
  assert.equal(k('Escape', { popoverOpen: true }), 'exit');
  assert.equal(k('Escape', { popoverOpen: true, defaultPrevented: true }), null);
});

test('a key something else already used (defaultPrevented) is left alone, Escape included', () => {
  for (const key of ['Escape', 'ArrowLeft', 'ArrowRight', ...LETTERS.map(([letter]) => letter)])
    assert.equal(k(key, { defaultPrevented: true }), null, key);
});

test('letters are also found by their place on the keyboard, for a layout that types another script there (P22)', () => {
  // The Arabic layout: W types ص, D ي, L م, F ب, N ى, O خ.
  const arabic: [string, string, TriageAction][] = [
    ['ص', 'KeyW', 'toggleWatched'],
    ['ي', 'KeyD', 'download'],
    ['م', 'KeyL', 'labels'],
    ['ب', 'KeyF', 'folders'],
    ['ى', 'KeyN', 'note'],
    ['خ', 'KeyO', 'open'],
  ];
  for (const [key, code, action] of arabic) assert.equal(k(key, { code }), action, `${key} at ${code}`);
  assert.equal(k('ц', { code: 'KeyW' }), 'toggleWatched', 'Cyrillic');
  assert.equal(k('ث', { code: 'KeyE' }), null, 'a place triage has no use for');
  assert.equal(k('ص', {}), null, 'without a code the letter alone decides');
});

test('a printable ASCII character at a letter\'s place is what that layout means there, not the letter (P22)', () => {
  assert.equal(k('z', { code: 'KeyW' }), null, 'AZERTY types z at W');
  assert.equal(k(',', { code: 'KeyW' }), null, 'Dvorak types a comma at W');
  assert.equal(k('e', { code: 'KeyD' }), null, 'Dvorak types e at D');
  assert.equal(k('w', { code: 'KeyZ' }), 'toggleWatched', 'the letter itself, wherever it sits');
  assert.equal(k('d', { code: 'KeyH' }), 'download');
  for (const key of [' ', '~', '1', ';', 'Z']) assert.equal(k(key, { code: 'KeyO' }), null, JSON.stringify(key));
});

test('the shortcuts are acted on in the capture phase (before a focused video seeks); Escape in the bubble phase', () => {
  const all: TriageAction[] = ['prev', 'next', 'prevItem', 'nextItem', 'toggleWatched', 'download', 'labels', 'folders', 'note', 'open'];
  for (const action of all) assert.equal(triageKeyPhase(action), 'capture', action);
  // So a picker, a new label or folder name form, or the help that is open sees Escape first and can keep it.
  assert.equal(triageKeyPhase('exit'), 'bubble');
});
