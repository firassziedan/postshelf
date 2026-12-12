import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastVideoIndex, stepIndex, swipeStep, SWIPE_MIN_PX } from './carousel.ts';

const items = (...types: ('image' | 'video')[]) => types.map((type) => ({ type }));

test('the slide whose end marks a post watched is its last video, in carousel order', () => {
  assert.equal(lastVideoIndex(items('video')), 0);
  assert.equal(lastVideoIndex(items('image', 'video', 'image')), 1);
  assert.equal(lastVideoIndex(items('video', 'image', 'video')), 2);
  assert.equal(lastVideoIndex(items('image', 'image')), null, 'photos only: never');
  assert.equal(lastVideoIndex([]), null);
});

test('stepping through slides stops at both ends', () => {
  assert.equal(stepIndex(0, 1, 3), 1);
  assert.equal(stepIndex(2, 1, 3), 2);
  assert.equal(stepIndex(0, -1, 3), 0);
  assert.equal(stepIndex(1, -1, 3), 0);
  assert.equal(stepIndex(0, 1, 1), 0);
});

test(`a swipe is at least ${SWIPE_MIN_PX} px across, and more across than up or down`, () => {
  assert.equal(SWIPE_MIN_PX, 40);
  assert.equal(swipeStep(-40, 0), 1, 'to the left: the next slide');
  assert.equal(swipeStep(40, 0), -1, 'to the right: the previous one');
  assert.equal(swipeStep(-39, 0), 0);
  assert.equal(swipeStep(-60, 70), 0, 'mostly a scroll');
  assert.equal(swipeStep(80, -30), -1);
  assert.equal(swipeStep(0, 0), 0);
});
