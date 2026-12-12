import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refuseStrayFileDrop } from './dropGuard.ts';

/** A drag event as the window sees it once every handler below it has run. */
function dragEvent(type: 'dragover' | 'drop', { types = ['Files'], prevented = false } = {}) {
  const event = {
    type,
    defaultPrevented: prevented,
    dataTransfer: { types, dropEffect: 'copy' as DataTransfer['dropEffect'] },
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
}

test('a file dragged over or dropped where nothing takes it is refused, so the tab never opens the file', () => {
  const over = dragEvent('dragover');
  refuseStrayFileDrop(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, 'none', 'the cursor says it cannot be dropped here');

  const drop = dragEvent('drop');
  refuseStrayFileDrop(drop);
  assert.equal(drop.defaultPrevented, true);
});

test('a drop zone that took the file is left alone', () => {
  for (const type of ['dragover', 'drop'] as const) {
    const taken = dragEvent(type, { prevented: true });
    refuseStrayFileDrop(taken);
    assert.equal(taken.dataTransfer.dropEffect, 'copy', type);
  }
});

test('dragging text or a link is not files: the browser handles it as usual', () => {
  for (const types of [['text/plain'], ['text/uri-list', 'text/html'], []]) {
    const text = dragEvent('dragover', { types });
    refuseStrayFileDrop(text);
    assert.equal(text.defaultPrevented, false, types.join());
    assert.equal(text.dataTransfer.dropEffect, 'copy');
  }
  const noData = { type: 'drop', defaultPrevented: false, dataTransfer: null, preventDefault: () => assert.fail('not refused') };
  refuseStrayFileDrop(noData);
});
