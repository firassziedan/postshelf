import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRAME_REACH_PX, pointerWentIntoFrame, shouldTakeKeyboardBack } from './frameFocus.ts';

const state = (over: Partial<Parameters<typeof shouldTakeKeyboardBack>[0]> = {}) => ({
  frameHasFocus: true,
  msSinceTab: 10_000,
  documentHasFocus: true,
  frameHovered: true,
  ...over,
});

test('a click that gave the keyboard to the frame hands it back to the popup', () => {
  assert.equal(shouldTakeKeyboardBack(state()), true);
});

test('focus that is not in the frame is left where it is', () => {
  assert.equal(shouldTakeKeyboardBack(state({ frameHasFocus: false })), false);
});

test('tabbing into the frame keeps the keyboard there, for a few moments after the Tab', () => {
  assert.equal(shouldTakeKeyboardBack(state({ msSinceTab: 0 })), false);
  assert.equal(shouldTakeKeyboardBack(state({ msSinceTab: 400 })), false);
  assert.equal(shouldTakeKeyboardBack(state({ msSinceTab: 401 })), true);
});

test('when the whole window loses focus (Alt-Tab after tabbing into the frame) nothing is handed back', () => {
  // The frame is still the page's active element then, and the Tab was long ago: only the window's focus tells.
  assert.equal(shouldTakeKeyboardBack(state({ documentHasFocus: false })), false);
});

test('the keyboard comes back only after a click into the frame', () => {
  // A click lands with the pointer over the frame; VoiceOver or Tab moving focus in does not.
  assert.equal(shouldTakeKeyboardBack(state({ frameHovered: true })), true);
  assert.equal(shouldTakeKeyboardBack(state({ frameHovered: false })), false);
});

test('a pointer over the frame is not enough on its own', () => {
  assert.equal(shouldTakeKeyboardBack(state({ frameHovered: true, frameHasFocus: false })), false);
  assert.equal(shouldTakeKeyboardBack(state({ frameHovered: true, documentHasFocus: false })), false);
  assert.equal(shouldTakeKeyboardBack(state({ frameHovered: true, msSinceTab: 0 })), false);
});

test('a pointer last seen next to the frame, or inside it, went into the frame', () => {
  const frame = { left: 200, top: 100, right: 500, bottom: 700 };
  const at = (x: number, y: number) => pointerWentIntoFrame(frame, { x, y });
  assert.equal(at(350, 400), true, 'inside (a frame that is not cross-origin reports hover itself, but the page may see the pointer there)');
  assert.equal(at(190, 400), true, 'just left of it: the last place the page saw the pointer before it went in');
  assert.equal(at(350, 100 - FRAME_REACH_PX), true, 'above it, as far as counts');
  assert.equal(at(500 + FRAME_REACH_PX, 700 + FRAME_REACH_PX), true, 'beyond the far corner, as far as counts');
  assert.equal(at(350, 100 - FRAME_REACH_PX - 1), false, 'a little further above');
  assert.equal(at(200 - FRAME_REACH_PX - 1, 400), false, 'a little further left');
  assert.equal(at(900, 400), false, 'parked on the other side of the page');
});

test('a pointer the page has never seen did not go into the frame', () => {
  assert.equal(pointerWentIntoFrame({ left: 0, top: 0, right: 10, bottom: 10 }, null), false);
});
