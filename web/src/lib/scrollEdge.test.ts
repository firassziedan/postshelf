import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moreAtEnd } from './scrollEdge.ts';

test('a row wider than its box has more at the end until it is scrolled there', () => {
  assert.equal(moreAtEnd({ scrollLeft: 0, scrollWidth: 900, clientWidth: 330 }), true);
  assert.equal(moreAtEnd({ scrollLeft: 400, scrollWidth: 900, clientWidth: 330 }), true);
  assert.equal(moreAtEnd({ scrollLeft: 570, scrollWidth: 900, clientWidth: 330 }), false);
});

test('a row that fits has nothing more, also with a fraction of a pixel to spare', () => {
  assert.equal(moreAtEnd({ scrollLeft: 0, scrollWidth: 600, clientWidth: 600 }), false);
  assert.equal(moreAtEnd({ scrollLeft: 0, scrollWidth: 601, clientWidth: 600 }), false);
  assert.equal(moreAtEnd({ scrollLeft: 569.5, scrollWidth: 900, clientWidth: 330 }), false);
});

test('right to left, the scroll runs negative and the end is on the left', () => {
  assert.equal(moreAtEnd({ scrollLeft: 0, scrollWidth: 900, clientWidth: 330 }), true);
  assert.equal(moreAtEnd({ scrollLeft: -300, scrollWidth: 900, clientWidth: 330 }), true);
  assert.equal(moreAtEnd({ scrollLeft: -570, scrollWidth: 900, clientWidth: 330 }), false);
});
