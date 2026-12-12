import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery } from '../../../shared/types.ts';
import {
  CONFIRM_AT,
  emptySelection,
  isSelected,
  needsConfirm,
  selectAll,
  selectedCount,
  selectionState,
  selectionSummary,
  setMany,
  toSelector,
  toggle,
} from './selection.ts';

test('selection', () => {
  let s = toggle(toggle(emptySelection(), 5), 5);
  assert.equal(selectedCount(s, 100), 0);
  s = toggle(selectAll(), 5);
  assert.equal(isSelected(s, 5), false);
  assert.equal(isSelected(s, 6), true);
  assert.equal(selectedCount(s, 100), 99);
  assert.deepEqual(toSelector(s, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [5] });
  assert.deepEqual(toSelector(toggle(emptySelection(), 3), DEFAULT_QUERY), { ids: [3] });
});

test('picking posts one by one', () => {
  const none = emptySelection();
  const s = toggle(toggle(toggle(none, 9), 2), 7);
  assert.deepEqual([9, 2, 7, 4].map((id) => isSelected(s, id)), [true, true, true, false]);
  assert.equal(selectedCount(s, 1000), 3);
  assert.deepEqual(toSelector(s, DEFAULT_QUERY), { ids: [2, 7, 9] });
  assert.equal(isSelected(toggle(s, 2), 2), false);
});

test('toggling returns a new selection and never changes the old one', () => {
  const none = emptySelection();
  const one = toggle(none, 1);
  assert.equal(isSelected(none, 1), false);
  assert.equal(isSelected(one, 1), true);
  const all = selectAll();
  const minusOne = toggle(all, 1);
  assert.equal(isSelected(all, 1), true);
  assert.equal(isSelected(minusOne, 1), false);
  assert.deepEqual(toSelector(all, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [] });
});

test('select-all keeps the unticked posts out, and ticking one again brings it back', () => {
  let s = selectAll();
  for (const id of [40, 3, 12]) s = toggle(s, id);
  assert.equal(selectedCount(s, 5000), 4997);
  assert.deepEqual(toSelector(s, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [3, 12, 40] });
  s = toggle(s, 12);
  assert.equal(isSelected(s, 12), true);
  assert.equal(selectedCount(s, 5000), 4998);
  assert.deepEqual(toSelector(s, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [3, 40] });
});

test('the count never goes below zero when the library shrinks under a selection', () => {
  const s = toggle(toggle(selectAll(), 1), 2);
  assert.equal(selectedCount(s, 1), 0);
  assert.equal(selectedCount(s, 0), 0);
});

test('a select-all selector carries the whole current query, taken at the moment of the action', () => {
  const s = toggle(selectAll(), 8);
  const query: LibraryQuery = {
    view: 'all',
    q: 'طبخ',
    kinds: ['reel'],
    labelIds: [2, 3],
    folderId: 4,
    savedFrom: 1_700_000_000,
    savedTo: 1_800_000_000,
    isPrivate: true,
    owner: 'chef.ali',
    sort: 'owner_asc',
    group: 'saved_month',
  };
  const selector = toSelector(s, query);
  assert.deepEqual(selector, { query, excludeIds: [8] });
  assert.deepEqual(Object.keys((selector as { query: object }).query).sort(), Object.keys(DEFAULT_QUERY).sort());
  assert.deepEqual(toSelector(s, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [8] });
});

test('the header checkbox is checked only when everything is, and half-ticked in between', () => {
  assert.equal(selectionState(emptySelection(), 620), 'none');
  assert.equal(selectionState(selectAll(), 620), 'all');
  assert.equal(selectionState(toggle(selectAll(), 7), 620), 'some', 'one unticked post');
  assert.equal(selectionState(toggle(toggle(selectAll(), 7), 7), 620), 'all', 'ticked again');
  assert.equal(selectionState(toggle(emptySelection(), 7), 620), 'some');
  assert.equal(selectionState(toggle(emptySelection(), 7), 1), 'all', 'the only post, ticked by hand');
  assert.equal(selectionState(selectAll(), 0), 'none', 'nothing to select');
  assert.equal(selectionState(toggle(selectAll(), 7), 1), 'none', 'the library shrank under the selection');
});

test('the summary of a selection, as the bulk bar shows it and a screen reader hears it', () => {
  assert.equal(selectionSummary(emptySelection(), 620), '');
  assert.equal(selectionSummary(toggle(toggle(emptySelection(), 1), 2), 620), '2 selected');
  assert.equal(selectionSummary(selectAll(), 620), 'All 620 selected');
  assert.equal(selectionSummary(toggle(selectAll(), 9), 620), 'All 619 selected');
  assert.equal(selectionSummary(selectAll(), 72_415), `All ${(72_415).toLocaleString()} selected`);
  assert.equal(selectionSummary(toggle(selectAll(), 9), 1), '', 'nothing left once the library shrank under it');
});

test('a range ticks or unticks every post in it, whatever each was before, and leaves the old selection as it was', () => {
  const some = toggle(toggle(emptySelection(), 2), 9);
  const ticked = setMany(some, [1, 2, 3], true);
  assert.deepEqual(toSelector(ticked, DEFAULT_QUERY), { ids: [1, 2, 3, 9] });
  assert.deepEqual(toSelector(setMany(ticked, [2, 3, 4], false), DEFAULT_QUERY), { ids: [1, 9] });
  assert.deepEqual(toSelector(some, DEFAULT_QUERY), { ids: [2, 9] });
  assert.deepEqual(toSelector(setMany(some, [], true), DEFAULT_QUERY), { ids: [2, 9] });
});

test('in select-all mode a range unticked joins the excluded posts, and ticked again leaves them', () => {
  const all = toggle(selectAll(), 7);
  const off = setMany(all, [5, 6, 7], false);
  assert.deepEqual(toSelector(off, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [5, 6, 7] });
  assert.equal(selectedCount(off, 100), 97);
  const on = setMany(off, [6, 7, 8], true);
  assert.deepEqual(toSelector(on, DEFAULT_QUERY), { query: DEFAULT_QUERY, excludeIds: [5] });
  assert.equal(isSelected(on, 8), true);
});

test('a one-click bulk action asks first by how many posts it touches, not by how they were ticked', () => {
  const byHand = (n: number) => setMany(emptySelection(), Array.from({ length: n }, (_, i) => i + 1), true);
  assert.equal(needsConfirm(byHand(CONFIRM_AT - 1), 72_415), false);
  assert.equal(needsConfirm(byHand(CONFIRM_AT), 72_415), true);
  assert.equal(needsConfirm(byHand(60), 60), true, 'sixty rows ticked one by one');
  assert.equal(needsConfirm(selectAll(), 3), false, 'select-all over a three-post search');
  assert.equal(needsConfirm(selectAll(), 41_203), true, 'the whole unwatched backlog');
  assert.equal(needsConfirm(toggle(selectAll(), 1), CONFIRM_AT), false, 'one unticked under the line');
  assert.equal(needsConfirm(emptySelection(), 72_415), false);
});
