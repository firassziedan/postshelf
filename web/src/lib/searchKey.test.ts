import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSearchKey, typesText } from './searchKey.ts';
import type { SearchKeyPress } from './searchKey.ts';

const press = (key: string, more: Partial<SearchKeyPress> = {}): boolean =>
  isSearchKey({
    key,
    code: key === '/' ? 'Slash' : '',
    repeat: false,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    targetIsEditable: false,
    dialogOpen: false,
    shutOut: false,
    ...more,
  });

test('"/" goes to the search box, also where the layout needs Shift for it', () => {
  assert.equal(press('/'), true);
  // A German layout types "/" with Shift+7: the key is "/", the place is another key's.
  assert.equal(press('/', { code: 'Digit7' }), true);
  assert.equal(press('?', { code: 'Slash' }), false);
  assert.equal(press('a', { code: 'KeyA' }), false);
});

test('on an Arabic layout the "/" key types a letter there, and still goes to the search box', () => {
  assert.equal(press('ظ', { code: 'Slash' }), true);
  // Where that place types an ASCII character the layout means it (a German layout types "-" there).
  assert.equal(press('-', { code: 'Slash' }), false);
  assert.equal(press('ظ', { code: 'KeyZ' }), false);
});

test('it stays out of the way of typing, dialogs, the browser\'s shortcuts and the lock', () => {
  assert.equal(press('/', { targetIsEditable: true }), false, 'typing a "/" in a field');
  assert.equal(press('/', { dialogOpen: true }), false, 'the post popup, the sheet or a picker');
  assert.equal(press('/', { shutOut: true }), false, 'the password lock is over the page');
  assert.equal(press('/', { ctrlKey: true }), false);
  assert.equal(press('/', { metaKey: true }), false);
  assert.equal(press('/', { altKey: true }), false);
  assert.equal(press('/', { repeat: true }), false);
  assert.equal(press('/', { isComposing: true }), false);
  assert.equal(press('/', { defaultPrevented: true }), false);
});

test('text fields, textareas, selects and contenteditable take typing; checkboxes and buttons do not', () => {
  const el = (tagName: string, type?: string, isContentEditable = false) => ({ tagName, type, isContentEditable });
  for (const typed of [el('INPUT'), el('INPUT', 'text'), el('INPUT', 'search'), el('INPUT', 'date'), el('TEXTAREA'), el('SELECT'), el('DIV', undefined, true)])
    assert.equal(typesText(typed), true, `${typed.tagName} ${typed.type ?? ''}`);
  // A list row's box, or the select-all box Clear leaves the focus on: "/" must still reach the search box.
  for (const notTyped of [el('INPUT', 'checkbox'), el('INPUT', 'CHECKBOX'), el('INPUT', 'radio'), el('INPUT', 'button'), el('BUTTON'), el('A')])
    assert.equal(typesText(notTyped), false, `${notTyped.tagName} ${notTyped.type ?? ''}`);
});
