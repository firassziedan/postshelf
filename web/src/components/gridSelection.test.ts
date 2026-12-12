import './testTsx.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery } from '../../../shared/types.ts';
import { card } from '../api/testFixtures.ts';
import { createQueryClient } from '../queryClient.ts';
import { emptySelection, selectAll, toggle } from '../state/selection.ts';
import type { Selection } from '../state/selection.ts';
import { createToasts } from '../state/toasts.ts';

// Picking posts in the grid, rendered with react-dom/server: each tile's checkbox (on hover with a mouse, on every tile
// once something is ticked), the tile once posts are being picked (no per-post buttons, the kind badge beside the box),
// a ticked tile, the ⋯ menu's Select, and the bulk bar that floats over the grid with a "select all" box, Move to
// Trash, or Restore in the Trash.

const { PostTile } = await import('./PostTile.tsx');
const { GridSelectionBar } = await import('./GridSelectionBar.tsx');

const render = (node: ReactNode) =>
  renderToString(
    createElement(QueryClientProvider, { client: createQueryClient(createToasts()) }, createElement(MemoryRouter, null, node)),
  ).replaceAll('<!-- -->', '');

const nothing = () => {};
const post = card(7, { ownerUsername: 'chef_ali', kind: 'reel' });
const tile = (more: { selected?: boolean; selecting?: boolean; pickable?: boolean } = {}) =>
  render(
    createElement(PostTile, {
      post,
      search: '',
      labels: new Map(),
      onToggleWatched: nothing,
      index: 3,
      selected: more.selected ?? false,
      selecting: more.selecting ?? false,
      onToggleSelected: more.pickable === false ? undefined : nothing,
    }),
  );
/** The checkbox's opening tag, and the classes of the label round it. */
const box = (html: string) => ({
  input: html.match(/<input type="checkbox"[^>]*>/)?.[0],
  label: html.match(/<label [^>]*class="([^"]*)"[^>]*><input type="checkbox"/)?.[1] ?? '',
});
const kindBadge = (html: string) => html.match(/<span class="([^"]*)"><svg[^>]*>.*?<\/svg>Reel<\/span>/)?.[1] ?? '';

test('a tile has a checkbox named after its account, shown on hover with a mouse and not on a touch screen', () => {
  const html = tile();
  const { input, label } = box(html);
  assert.ok(input, 'a checkbox');
  assert.match(input, /aria-label="Select post by @chef_ali"/);
  assert.doesNotMatch(input, /checked=""/);
  assert.match(label, /\bopacity-0\b/);
  assert.match(label, /\bgroup-hover:opacity-100\b/);
  assert.match(label, /\bpointer-coarse:hidden\b/);
  // The kind badge sits where the box shows, and steps out of its way on hover.
  assert.match(kindBadge(html), /\bstart-2\b.*\bgroup-hover:opacity-0\b/);
  // The per-post buttons are there as before.
  assert.match(html, /aria-label="Mark as watched"/);
});

test('without a way to tick posts (while the grid is out of date) a tile has no checkbox', () => {
  const html = tile({ pickable: false });
  assert.equal(box(html).input, undefined);
  assert.match(kindBadge(html), /\bstart-2\b/);
  assert.doesNotMatch(kindBadge(html), /group-hover:opacity-0/);
});

test('while posts are picked every tile shows its box, the per-post buttons go, and the kind badge moves over', () => {
  const html = tile({ selecting: true });
  const { label } = box(html);
  assert.doesNotMatch(label, /\bopacity-0\b|pointer-coarse:hidden/);
  assert.doesNotMatch(html, /aria-label="Mark as watched"|aria-label="More actions"|aria-label="Labels"/);
  assert.match(kindBadge(html), /\bstart-10\b/);
});

test('a ticked tile is checked, ringed in the accent and tinted', () => {
  const html = tile({ selecting: true, selected: true });
  assert.match(box(html).input ?? '', /checked=""/);
  assert.match(html, /role="listitem" class="[^"]*\bring-\[3px\] ring-accent\b/);
  assert.match(html, /<div aria-hidden="true" class="absolute inset-0 bg-accent\/20"><\/div>/);
  assert.doesNotMatch(tile({ selecting: true }), /bg-accent\/20/);
});

const bar = (selection: Selection, state: 'none' | 'some' | 'all', query: LibraryQuery = DEFAULT_QUERY) =>
  render(
    createElement(GridSelectionBar, { selection, state, query, total: 620, onToggleAll: nothing, onClear: nothing, inert: false }),
  );

test('the grid\'s bulk bar floats over the bottom, with select all, the bulk actions and Move to Trash', () => {
  const html = bar(toggle(emptySelection(), 7), 'some');
  assert.match(html, /^<div class="[^"]*\babsolute inset-x-0 bottom-\[max\(1rem,env\(safe-area-inset-bottom\)\)\]/);
  assert.match(html, /<input type="checkbox" aria-label="Select all 620 posts"/);
  assert.match(html, /1 selected/);
  for (const action of ['Mark watched', 'Add label', 'Add to folder', 'Download', 'Move to Trash', 'Clear'])
    assert.ok(html.includes(`${action}</button>`) || html.includes(`${action}<svg`), action);
  assert.doesNotMatch(html, />Restore</);
});

test('in the Trash the bar restores instead, and select all says so when every post is ticked', () => {
  const html = bar(selectAll(), 'all', { ...DEFAULT_QUERY, view: 'trash' });
  assert.match(html, /Restore<\/button>/);
  assert.doesNotMatch(html, /Move to Trash/);
  assert.match(html, /All 620 selected/);
  assert.match(html, /<input type="checkbox" aria-label="Select all 620 posts"[^>]*checked=""/);
});
