import assert from 'node:assert/strict';
import { test } from 'node:test';
import { columnsFor, gridMetrics, pagesForRange } from './gridLayout.ts';

test('columns are width / 180 rounded down, never fewer than two', () => {
  assert.equal(columnsFor(0), 2);
  assert.equal(columnsFor(200), 2);
  assert.equal(columnsFor(359), 2);
  assert.equal(columnsFor(360), 2);
  assert.equal(columnsFor(540), 3);
  assert.equal(columnsFor(899), 4);
  assert.equal(columnsFor(900), 5);
  assert.equal(columnsFor(1200), 6);
});

test('tiles are 9:16 and fill the width between the gaps', () => {
  const { columns, gap, tileWidth, tileHeight, rowHeight } = gridMetrics(1000);
  assert.equal(columns, 5);
  assert.ok(Math.abs(tileWidth * columns + gap * (columns - 1) - 1000) < 0.001);
  assert.ok(Math.abs(tileHeight / tileWidth - 16 / 9) < 0.001);
  assert.equal(rowHeight, tileHeight + gap);
});

test('pagesForRange lists every 200-post window an index range touches', () => {
  assert.deepEqual(pagesForRange(0, 39, 72415), [0]);
  assert.deepEqual(pagesForRange(190, 210, 72415), [0, 1]);
  assert.deepEqual(pagesForRange(200, 399, 72415), [1]);
  assert.deepEqual(pagesForRange(399, 400, 72415), [1, 2]);
});

test('pagesForRange stays inside the list', () => {
  assert.deepEqual(pagesForRange(-30, 10, 500), [0]);
  assert.deepEqual(pagesForRange(390, 460, 450), [1, 2]);
  assert.deepEqual(pagesForRange(0, 50, 0), []);
  assert.deepEqual(pagesForRange(5, 3, 100), []);
});
