import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tileClick } from './tileClick.ts';

const click = (selecting: boolean, keys: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) =>
  tileClick({ selecting, shiftKey: false, metaKey: false, ctrlKey: false, ...keys });

test('while nothing is ticked a tile is a link: every click opens the post', () => {
  assert.equal(click(false), 'open');
  assert.equal(click(false, { shiftKey: true }), 'open');
  assert.equal(click(false, { metaKey: true }), 'open');
});

test('once a post is ticked a click ticks the tile, Shift-click a range, and ⌘ or Ctrl still open the post', () => {
  assert.equal(click(true), 'toggle');
  assert.equal(click(true, { shiftKey: true }), 'range');
  assert.equal(click(true, { metaKey: true }), 'open');
  assert.equal(click(true, { ctrlKey: true, shiftKey: true }), 'open');
});
