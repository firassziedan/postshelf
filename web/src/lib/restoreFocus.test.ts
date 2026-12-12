import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { restoreFocus } from './restoreFocus.ts';

// restoreFocus against a stand-in for the page: frames and the clock are driven by hand, so a slow display
// and a fast one can be told apart.

type Fake = { focused: number; focus: () => void; pathname?: string };
const element = (pathname?: string): Fake => {
  const el: Fake = { focused: 0, focus: () => void el.focused++, pathname };
  return el;
};

const realDocument = globalThis.document;
const realFrame = globalThis.requestAnimationFrame;
let clock = 0;
let frames: (() => void)[] = [];
let links: Fake[] = [];
let active: unknown;
let main: Fake;
const body = {};

beforeEach(() => {
  clock = 0;
  frames = [];
  links = [];
  main = element();
  active = body;
  mock.method(performance, 'now', () => clock);
  globalThis.requestAnimationFrame = ((callback: () => void) => frames.push(callback)) as never;
  globalThis.document = {
    body,
    get activeElement() {
      return active;
    },
    querySelector: (selector: string) => (selector === 'main' ? main : null),
    querySelectorAll: () => links,
  } as never;
});
afterEach(() => {
  mock.restoreAll();
  globalThis.document = realDocument;
  globalThis.requestAnimationFrame = realFrame;
});

/** Runs the frames asked for so far, one display refresh (`ms` later) at a time, until `until` ms have passed. */
function run(ms: number, until: number) {
  while (clock + ms <= until && frames.length > 0) {
    clock += ms;
    const due = frames;
    frames = [];
    for (const frame of due) frame();
  }
}

/** The post the popup showed last, as it has it: its library id and its Instagram code. */
const shown = { id: 42, shortcode: 'abc' };
const far = { id: 9, shortcode: 'far' };

test('without a reveal the tile is focused at once, or else the main area', () => {
  const tile = element('/p/42');
  links = [element('/p/abc'), tile]; // a link by Instagram code is not the tile (A19)
  restoreFocus(shown);
  assert.deepEqual([links[0].focused, tile.focused, main.focused], [0, 1, 0]);
  restoreFocus({ id: 7 });
  assert.deepEqual([tile.focused, main.focused], [1, 1]);
  restoreFocus(null);
  assert.equal(main.focused, 2);
  assert.equal(frames.length, 0, 'and it does not wait');
});

test('after a reveal it waits for the tile for 1.5 seconds, however fast the frames come', () => {
  restoreFocus(far, () => {});
  run(7, 1_400); // a 144 Hz display: about 200 frames, over three times the old budget of 60
  assert.equal(frames.length, 1, 'still waiting');
  assert.equal(main.focused, 0);

  const tile = element('/p/9');
  links = [tile]; // the list has scrolled, the tile has been drawn
  run(7, 1_600);
  assert.deepEqual([tile.focused, main.focused], [1, 0]);
  assert.equal(frames.length, 0);
});

test('a tile that never appears gives up after 1.5 seconds, however slow the frames are', () => {
  restoreFocus(far, () => {});
  run(100, 1_400); // 10 frames a second: 14 frames, far under the old budget
  assert.deepEqual([frames.length, main.focused], [1, 0]);
  run(100, 1_600);
  assert.deepEqual([frames.length, main.focused], [0, 1], 'the main area gets the focus, and the waiting stops');
});

test('it gives up quietly when the user has put focus somewhere else meanwhile', () => {
  restoreFocus(far, () => {});
  run(16, 200);
  active = element(); // a search box, say
  links = [element('/p/9')];
  run(16, 3_000);
  assert.equal(links[0].focused, 0);
  assert.equal(main.focused, 0);
  assert.equal(frames.length, 0);
});
