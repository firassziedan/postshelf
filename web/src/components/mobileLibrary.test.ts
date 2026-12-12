import './testTsx.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, createRef } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { Label, LibraryQuery, PostCard, SidebarCounts } from '../../../shared/types.ts';
import { queryKeys } from '../api/keys.ts';
import { card } from '../api/testFixtures.ts';
import { savedDateLabel } from '../lib/dates.ts';
import { listMetrics } from '../lib/listMetrics.ts';
import { createQueryClient } from '../queryClient.ts';
import { CONFIRM_AT, emptySelection, selectAll, setMany } from '../state/selection.ts';
import type { Selection } from '../state/selection.ts';
import { createToasts } from '../state/toasts.ts';

// The library page on a phone (M1, M3), rendered with react-dom/server: the top bar is one row at every width, with a
// Filters button (a popover from `md` up, a sheet that also holds the sort, grouping and Triage on a phone) and chips for
// the filters in effect; the list rows stack on a phone. The phone-only parts are `max-md:`/`md:` scoped.

const { SheetFilters, TopBar } = await import('./TopBar.tsx');
const { FilterPanel, fieldClass, filterCount, savedRangeLabel } = await import('./FilterPanel.tsx');
const { FiltersSheet, tabTarget } = await import('./FiltersSheet.tsx');
const { ListRow } = await import('./ListRow.tsx');
const { ListHeader } = await import('./ListHeader.tsx');
const { PostTile } = await import('./PostTile.tsx');
const { BulkBar } = await import('./BulkBar.tsx');
const { EmptyLibrary } = await import('./LibraryMessage.tsx');
const { ProgressStrip } = await import('./ProgressStrip.tsx');

/** Renders `node` with the app's providers; `seed` fills the query cache first (for components that read it). */
const render = (node: ReactNode, seed?: (client: ReturnType<typeof createQueryClient>) => void) => {
  const client = createQueryClient(createToasts());
  seed?.(client);
  return renderToString(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, node)),
  ).replaceAll('<!-- -->', '');
};

const nothing = () => {};
const topBar = (query: LibraryQuery) =>
  render(
    createElement(TopBar, {
      query,
      setQuery: nothing,
      layout: 'grid',
      onLayoutChange: nothing,
      onClearFilters: nothing,
    }),
  );

/** The Filters button (the first that opens a dialog): its opening tag, and its text with the tags taken out. */
function filtersButton(html: string): [string, string] | undefined {
  const match = html.match(/(<button [^>]*aria-haspopup="dialog"[^>]*>)(.*?)<\/button>/s);
  return match ? [match[1] ?? '', (match[2] ?? '').replace(/<[^>]*>/g, '')] : undefined;
}

test('the Filters button counts each active type, the account filter, the date range (once) and, on a phone, the sort', () => {
  assert.equal(filterCount(DEFAULT_QUERY, true), 0);
  assert.equal(filterCount({ ...DEFAULT_QUERY, q: 'pasta', folderId: 3, labelIds: [1], view: 'all' }, true), 0);
  const everything: LibraryQuery = {
    ...DEFAULT_QUERY,
    kinds: ['reel', 'post'],
    isPrivate: false,
    sort: 'owner_asc',
    savedFrom: 1_700_000_000,
    savedTo: 1_700_100_000,
  };
  // Both ends of the range are one filter, as they are one chip.
  assert.equal(filterCount(everything, true), 5);
  assert.equal(filterCount({ ...DEFAULT_QUERY, savedFrom: 1_700_000_000 }, false), 1);

  assert.deepEqual(filtersButton(topBar(DEFAULT_QUERY))?.[1], 'Filters');
  assert.equal(filtersButton(topBar({ ...DEFAULT_QUERY, kinds: ['reel'] }))?.[1], 'Filters1');
  const three = filtersButton(topBar({ ...DEFAULT_QUERY, kinds: ['reel'], isPrivate: true, savedTo: 1_700_000_000 }));
  assert.equal(three?.[1], 'Filters3');
  // A screen reader says what the number is, not "Filters 3"; with none active the visible text is the name.
  assert.match(three?.[0] ?? '', /aria-label="Filters, 3 active"/);
  assert.doesNotMatch(filtersButton(topBar(DEFAULT_QUERY))?.[0] ?? '', /aria-label=/);
  // From md up the sort has a button of its own, so there the number leaves it out; on a phone the sheet holds the sort.
  const sorted: LibraryQuery = { ...DEFAULT_QUERY, sort: 'owner_asc' };
  assert.equal(filterCount(sorted, false), 0);
  assert.equal(filterCount(sorted, true), 1);
  assert.equal(filtersButton(topBar(sorted))?.[1], 'Filters');
});

test('the top bar is one row: search, Filters, then from md Sort & group and Triage, and the layout switch', () => {
  const html = topBar(DEFAULT_QUERY);
  const button = filtersButton(html)?.[0] ?? '';
  assert.match(button, /aria-expanded="false"/);
  assert.doesNotMatch(button, /\b(max-)?md:hidden\b/);
  assert.match(html, /^<div><div class="flex items-center gap-2">/);
  assert.match(
    html,
    /aria-label="Search saved posts".*<button [^>]*aria-haspopup="dialog"[^>]*>.*<span class="max-md:sr-only">Filters<\/span><\/button><button [^>]*aria-label="Sort &amp; group: newest saved"[^>]*>.*Sort &amp; group.*<\/button><a [^>]*>.*Triage<\/span><\/a><div role="group" aria-label="Layout"/s,
  );
  // On a phone the sort and Triage move into the Filters sheet; the layout switch stays everywhere.
  assert.match(html.match(/<button [^>]*aria-label="Sort &amp; group[^"]*"[^>]*class="([^"]*)"/)?.[1] ?? '', /(^| )max-md:hidden( |$)/);
  const triage = html.match(/<a [^>]*class="([^"]*)"[^>]*>(?:(?!<\/a>).)*<span class="([^"]*)">Triage<\/span><\/a>/s);
  assert.match(triage?.[1] ?? '', /(^| )max-md:hidden( |$)/);
  // Between md and lg the bar shows Triage and Sort & group by their icons, so the row fits beside the sidebar.
  assert.equal(triage?.[2], 'max-lg:sr-only');
  assert.match(html, /<span class="max-lg:hidden">Sort &amp; group<\/span>/);
  assert.doesNotMatch(html.match(/<div role="group" aria-label="Layout" class="([^"]*)"/)?.[1] ?? 'hidden', /(^| )((max-)?md:)?hidden( |$)/);
  // A grouping or another sort tints the button and says so; its name starts with the words it shows.
  assert.match(
    topBar({ ...DEFAULT_QUERY, sort: 'saved_asc', group: 'saved_month' }),
    /aria-label="Sort &amp; group: oldest saved, grouped by saved: month"[^>]*class="[^"]*\bbg-accent\/12\b/,
  );
  // While its popover is open an active button keeps its tint: the grey of an open neutral one is not on it.
  const active = filtersButton(topBar({ ...DEFAULT_QUERY, kinds: ['reel'] }))?.[0] ?? '';
  assert.match(active, /\baria-expanded:bg-accent\/20\b/);
  assert.doesNotMatch(active, /\baria-expanded:bg-raised\b/);
});

test('each filter in effect is a chip under the bar that takes itself off, then Clear all; none, no row', () => {
  assert.doesNotMatch(topBar(DEFAULT_QUERY), /Filters in effect|Clear all/);
  assert.doesNotMatch(topBar({ ...DEFAULT_QUERY, q: 'pasta', sort: 'owner_asc', group: 'account' }), /Filters in effect/);
  const html = topBar({ ...DEFAULT_QUERY, kinds: ['reel', 'tv'], isPrivate: false, savedFrom: 1_700_000_000 });
  const chips = html.match(/<ul aria-label="Filters in effect"[^>]*>(.*?)<\/ul>/s)?.[1] ?? '';
  const names = [...chips.matchAll(/<bdi [^>]*>([^<]*)<\/bdi>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['Reels', 'IGTV', 'Public accounts', savedRangeLabel(1_700_000_000, null)]);
  for (const name of names) assert.ok(chips.includes(`aria-label="Remove filter ${name}"`), name);
  assert.match(html, /<li><button [^>]*>Clear all<\/button><\/li><\/ul>/);
  // A folder or label shows (by a stand-in name) before its name has loaded, or once it no longer exists, so Clear all
  // is there whenever the list is filtered.
  const unnamed = topBar({ ...DEFAULT_QUERY, folderId: 7, labelIds: [3] });
  assert.deepEqual([...unnamed.matchAll(/<bdi [^>]*>([^<]*)<\/bdi>/g)].map((m) => m[1]), ['Folder', 'Label']);
  assert.match(unnamed, />Clear all<\/button>/);
});

test('the saved-date chip says the range, or since or until when one end is open', () => {
  const day = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });
  assert.equal(savedRangeLabel(null, null), null);
  assert.equal(savedRangeLabel(1_700_000_000, 1_710_000_000), `Saved ${day(1_700_000_000)} – ${day(1_710_000_000)}`);
  assert.equal(savedRangeLabel(1_700_000_000, null), `Saved since ${day(1_700_000_000)}`);
  assert.equal(savedRangeLabel(null, 1_710_000_000), `Saved until ${day(1_710_000_000)}`);
});

test('the filter panel has titled sections: Type, Accounts (one of three), Saved between', () => {
  const html = render(createElement(FilterPanel, { query: { ...DEFAULT_QUERY, isPrivate: true }, setQuery: nothing }));
  const titles = [...html.matchAll(/<h3 id="([^"]+)"[^>]*>([^<]*)<\/h3>/g)];
  assert.deepEqual(titles.map((m) => m[2]), ['Type', 'Accounts', 'Saved between']);
  // Each section is one group named by its title (Accounts a radio group), with no unnamed or doubled group inside.
  const roles = titles.map(([, id]) => html.match(new RegExp(`role="([a-z]+)" aria-labelledby="${id}"`))?.[1]);
  assert.deepEqual(roles, ['group', 'radiogroup', 'group']);
  assert.equal([...html.matchAll(/role="(group|radiogroup)"/g)].length, 3);
  // The accounts are radios (one choice, arrow keys move it), the checked one the filter in the query.
  const radios = [...html.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
  assert.equal(radios.length, 3);
  assert.deepEqual(radios.map((r) => r.match(/aria-label="([^"]+)"/)?.[1]), ['Any account', 'Private accounts only', 'Public accounts only']);
  assert.deepEqual(radios.map((r) => / checked=""/.test(r)), [false, true, false]);
  // With no dates there is nothing to clear; with one there is.
  assert.doesNotMatch(html, /Clear dates/);
  assert.match(render(createElement(FilterPanel, { query: { ...DEFAULT_QUERY, savedTo: 1_700_000_000 }, setQuery: nothing })), />Clear dates<\/button>/);
});

test('the filters sheet is a labelled modal dialog with a close button, the filters, the sort and grouping, and Triage', () => {
  const html = render(
    createElement(FiltersSheet, {
      onClose: nothing,
      opener: createRef<HTMLButtonElement>(),
      children: createElement(SheetFilters, { query: DEFAULT_QUERY, setQuery: nothing }),
    }),
  );
  assert.match(html, /^<div class="[^"]*\bmd:hidden\b/);
  const dialog = html.match(/<div [^>]*role="dialog"[^>]*>/)?.[0] ?? '';
  assert.match(dialog, /aria-modal="true"/);
  const titleId = dialog.match(/aria-labelledby="([^"]+)"/)?.[1];
  assert.ok(titleId);
  assert.match(html, new RegExp(`<h2 id="${titleId}"[^>]*>Filters</h2>`));
  assert.match(html, /<button [^>]*aria-label="Close filters"/);
  for (const control of ['>Type</h3>', 'aria-label="Any account"', 'aria-label="Saved from"', 'aria-label="Saved to"', 'aria-label="Sort"', 'aria-label="Group by"'])
    assert.ok(html.includes(control), control);
  // Triage last, full width and named in full at every width (the bar shows only its icon below lg).
  assert.match(html, /<a [^>]*class="[^"]*\bw-full\b[^"]*"[^>]*>(?:(?!<\/a>).)*<span class="">Triage<\/span><\/a><\/div><\/div><\/div><\/div>$/s);
});

test('Tab stays in the filters sheet, also when focus fell to the page because the focused control went away', () => {
  const [sheet, close, kind, clear] = ['sheet', 'close', 'kind', 'clear'];
  const items = [close, kind, clear];
  // In the sheet: the browser moves focus, except at either end, where it wraps round.
  assert.equal(tabTarget(items, kind, 'sheet', false, sheet), null);
  assert.equal(tabTarget(items, clear, 'sheet', false, sheet), close);
  assert.equal(tabTarget(items, close, 'sheet', true, sheet), clear);
  assert.equal(tabTarget(items, sheet, 'sheet', true, sheet), clear);
  // "Clear filters" (or a chip's ✕) was tapped and is gone, so focus is on the page: it comes back into the sheet.
  assert.equal(tabTarget(items, null, 'page', false, sheet), close);
  assert.equal(tabTarget(items, null, 'page', true, sheet), clear);
  // A label or folder picker opened from the sheet is drawn on the page and keeps its own Tab.
  assert.equal(tabTarget(items, 'picker', 'elsewhere', false, sheet), null);
  // Nothing to tab to: focus stays on the sheet itself.
  assert.equal(tabTarget([], null, 'page', false, sheet), sheet);
  assert.equal(tabTarget([], sheet, 'sheet', false, sheet), sheet);
});

const post = card(42, {
  shortcode: 'DeqVE3EZnHH',
  url: 'https://www.instagram.com/p/DeqVE3EZnHH/',
  ownerUsername: 'chef_ali',
  captionPreview: '#food وصفة سهلة للعشاء',
  savedAt: 1_700_000_000,
  thumbVersion: 1,
  igStatus: 'ok',
});

const rowProps = (p: PostCard, labels: ReadonlyMap<number, Label> = new Map()) => ({
  post: p,
  top: 0,
  height: 80,
  selected: false,
  search: '',
  labels,
  folders: new Map(),
  index: 0,
  onToggleSelected: nothing,
  onToggleWatched: nothing,
});
const row = (p: PostCard, labels: ReadonlyMap<number, Label> = new Map()) => render(createElement(ListRow, rowProps(p, labels)));

test('on a phone a list row stacks the account over a two-line caption, at its phone height', () => {
  const html = row(post);
  const tag = html.match(/<div role="listitem" class="([^"]*)" style="([^"]*)"/);
  assert.ok(tag);
  // Four columns below md (checkbox, thumbnail, text, status); the desktop columns from md up.
  assert.match(tag[1], /(^| )grid-cols-\[1\.25rem_2rem_minmax\(0,1fr\)_auto\]( |$)/);
  assert.match(tag[1], / md:grid-cols-\[1\.25rem_2rem_minmax\(0,7rem\)_minmax\(0,1fr\)_4\.5rem\]/);
  assert.match(tag[2], /height:80px/);
  // The account and the caption share one cell below md, and are two cells (display: contents) from md up.
  // The caption's direction comes from Caption (captionDirection), not a literal dir="auto": dir="auto" reads the
  // first letter, so "#food <Arabic>" would be laid out left to right. Kept pending the controller's ruling on the
  // task 8a report's concern 1; the LTR case below pins the other script.
  assert.match(html, /<div class="flex min-w-0 flex-col md:contents"><a [^>]*>.*@.*chef_ali.*<\/a><p dir="rtl" class="[^"]*\bline-clamp-1 max-md:line-clamp-2\b/);
  assert.match(
    row({ ...post, captionPreview: 'Easy pasta for dinner #food' }),
    /<div class="flex min-w-0 flex-col md:contents"><a [^>]*>.*<\/a><p dir="ltr" class="[^"]*\bline-clamp-1 max-md:line-clamp-2\b/,
  );
  // The checkbox and the watched toggle stay.
  assert.match(html, /type="checkbox"/);
  assert.match(html, /aria-label="Watched"/);
});

test('the date and the chips, and their wider templates, are md: scoped, so a wide phone keeps four columns', () => {
  const label: Label = { id: 1, name: 'Recipes', color: '#e11d48' };
  const html = row({ ...post, labelIds: [1] }, new Map([[1, label]]));
  const rowClass = html.match(/<div role="listitem" class="([^"]*)"/)?.[1] ?? '';
  assert.ok(rowClass.includes(' md:@xl:grid-cols-['), rowClass);
  assert.ok(rowClass.includes(' md:@4xl:grid-cols-['), rowClass);
  const time = html.match(/<time [^>]*class="([^"]*)"/)?.[1] ?? '';
  assert.match(time, /(^| )hidden md:@xl:block( |$)/);
  const chips = html.match(/<div class="([^"]*)"><span class="[^"]*" title="Recipes">/)?.[1] ?? '';
  assert.match(chips, /(^| )hidden md:@4xl:flex( |$)/);
  // No container-query class without md: in front of it is left anywhere in the row: below md the list container
  // can still be @xl (a 576-767 px phone), and the date or the desktop template would break the 80 px row.
  for (const bare of ['@xl:grid-cols', '@4xl:grid-cols', '@xl:block', '@4xl:flex'])
    assert.doesNotMatch(html, new RegExp(`(^|[\\s"])${bare}`), bare);
});

test('the column names are hidden on a phone, but not the bulk bar that replaces them', () => {
  const header = (bar?: ReactNode) =>
    render(createElement(ListHeader, { state: 'none', total: 3, onToggleAll: nothing, checkbox: createRef<HTMLInputElement>(), bar })).match(
      /^<div class="([^"]*)"/,
    )?.[1] ?? '';
  assert.match(header(), /\bmax-md:hidden\b/);
  assert.doesNotMatch(header(createElement('span', null, 'bar')), /(^| )((max-)?md:)?hidden( |$)/);
});

test('the list rows are taller and the header takes no room on a phone, unless posts are ticked', () => {
  assert.deepEqual(listMetrics({ phone: false, ticking: false }), { rowHeight: 64, headerHeight: 40 });
  assert.deepEqual(listMetrics({ phone: false, ticking: true }), { rowHeight: 64, headerHeight: 40 });
  assert.deepEqual(listMetrics({ phone: true, ticking: false }), { rowHeight: 80, headerHeight: 0 });
  assert.deepEqual(listMetrics({ phone: true, ticking: true }), { rowHeight: 80, headerHeight: 40 });
});

/** The class tokens of the first element `pattern` matches (its tag must carry `class="…"`). */
const classOf = (html: string, pattern: RegExp): string[] => (html.match(pattern)?.[1] ?? '').split(/\s+/).filter(Boolean);

const tile = (p: PostCard, more: { labels?: ReadonlyMap<number, Label>; dimWatched?: boolean } = {}) =>
  render(createElement(PostTile, { post: p, search: '', labels: more.labels ?? new Map(), onToggleWatched: nothing, dimWatched: more.dimWatched }));

test('a tile paints no backdrop blur on its badges; its quick actions keep it for the mouse only', () => {
  const html = tile({ ...post, watched: true, removed: true, isPrivate: true, hasNote: true, downloadState: 'failed', igStatus: 'unavailable' });
  const spans = [...html.matchAll(/<span class="([^"]*)"/g)].map((m) => m[1] ?? '');
  assert.ok(spans.length > 5);
  for (const classes of spans) assert.doesNotMatch(classes, /backdrop-blur/, classes);
  // White 10 px text over a white thumbnail: the badge's fill is dark enough for AA, the red ones a darker red.
  assert.match(html, /<span class="[^"]*\bbg-black\/60\b[^"]*"><svg/);
  assert.match(html, /<span class="[^"]*\bbg-red-700\/85\b[^"]*">Removed<\/span>/);
  assert.match(html, /<span class="[^"]*\bbg-red-700\/85\b[^"]*">Download failed<\/span>/);
  for (const classes of [...html.matchAll(/<button [^>]*class="([^"]*)"/g)].map((m) => m[1] ?? '')) {
    assert.match(classes, /(^| )backdrop-blur-md( |$)/, classes);
    assert.match(classes, /(^| )pointer-coarse:backdrop-filter-none( |$)/, classes);
  }
});

test('watched tiles fade back, but not in the Watched view, where every tile is watched', () => {
  const faded = /class="[^"]*\bopacity-45 saturate-50\b/;
  assert.match(tile({ ...post, watched: true }), faded);
  assert.doesNotMatch(tile({ ...post, watched: true }, { dimWatched: false }), faded);
  assert.doesNotMatch(tile(post), faded);
  // The badge still says it.
  assert.match(tile({ ...post, watched: true }, { dimWatched: false }), />Watched<\/span>/);
});

test('a tile shows its keyboard focus as a ring round the tile, not an outline over the thumbnail', () => {
  const html = tile(post);
  const wrapper = classOf(html, /<div role="listitem" class="([^"]*)"/);
  assert.ok(wrapper.includes('has-[a:focus-visible]:ring-2') && wrapper.includes('has-[a:focus-visible]:ring-accent'), wrapper.join(' '));
  const link = classOf(html, /<a [^>]*class="([^"]*)"/);
  assert.ok(link.includes('outline-none'), link.join(' '));
  assert.ok(!link.some((c) => c.startsWith('focus-visible:outline-offset')), link.join(' '));
});

test('a tile\'s label dots are named for a screen reader, after the account', () => {
  const labels = new Map<number, Label>([
    [1, { id: 1, name: 'Recipes', color: '#e11d48' }],
    [2, { id: 2, name: 'وصفات', color: '#16a34a' }],
  ]);
  const html = tile({ ...post, labelIds: [1, 2] }, { labels });
  assert.match(html, /chef_ali.*<span class="sr-only">Labels: Recipes, وصفات<\/span>/s);
  const dots = [...html.matchAll(/<span [^>]*title="(Recipes|وصفات)"[^>]*>/g)].map((m) => m[0]);
  assert.equal(dots.length, 2);
  for (const dot of dots) assert.match(dot, /aria-hidden="true"/);
  assert.doesNotMatch(tile(post), /Labels:/);
});

test('a thumbnail is not lazy: the virtualizer already bounds what loads, and decodes off the main thread', () => {
  const img = row(post).match(/<img [^>]*>/)?.[0] ?? '';
  assert.match(img, /decoding="async"/);
  assert.doesNotMatch(img, /loading=/);
});

test('a watched row fades its thumbnail only; its account turns muted and its caption stays readable', () => {
  const thumb = (html: string) => classOf(html, /<span role="img" [^>]*class="([^"]*)"/);
  const account = (html: string) => classOf(html, /<a [^>]*class="([^"]*)"/);
  const caption = (html: string) => classOf(html, /<p dir="[a-z]+" class="([^"]*)"/);
  const watched = row({ ...post, watched: true });
  assert.ok(thumb(watched).includes('opacity-55'));
  assert.ok(account(watched).includes('text-muted'));
  assert.ok(!account(watched).some((c) => c.startsWith('opacity-')), account(watched).join(' '));
  assert.ok(!caption(watched).some((c) => c.startsWith('opacity-')), caption(watched).join(' '));
  assert.ok(caption(watched).includes('text-muted'));
  // Unwatched, and in the Watched view, nothing is faded.
  for (const html of [row(post), render(createElement(ListRow, { ...rowProps({ ...post, watched: true }), dimWatched: false }))]) {
    assert.ok(!thumb(html).includes('opacity-55'));
    assert.ok(!account(html).includes('text-muted'));
  }
});

test('a row shows the day it was saved in the viewer\'s locale', () => {
  assert.match(row(post), new RegExp(`<time [^>]*>${savedDateLabel(post.savedAt)}</time>`));
});

test('on a phone the row and header checkboxes take taps across the row\'s padding, with the template unchanged', () => {
  const box = classOf(row(post), /<label class="([^"]*)"/);
  for (const c of ['max-md:-mx-3', 'max-md:px-3', 'select-none']) assert.ok(box.includes(c), box.join(' '));
  const header = render(createElement(ListHeader, { state: 'none', total: 3, onToggleAll: nothing, checkbox: createRef<HTMLInputElement>() }));
  const all = classOf(header, /<label class="([^"]*)"/);
  for (const c of ['max-md:-mx-3', 'max-md:px-3']) assert.ok(all.includes(c), all.join(' '));
});

test('the search box says "/" reaches it, with a keycap on a fine pointer while the box is empty', () => {
  const html = topBar(DEFAULT_QUERY);
  assert.match(html, /<input [^>]*aria-label="Search saved posts" aria-keyshortcuts="\/"/);
  assert.match(classOf(html, /<input [^>]*class="([^"]*)"/).join(' '), /^peer /);
  const cap = classOf(html, /<kbd [^>]*class="([^"]*)"[^>]*>\/<\/kbd>/);
  for (const c of ['peer-focus:hidden', 'max-md:hidden', 'pointer-coarse:hidden']) assert.ok(cap.includes(c), cap.join(' '));
  // With a search in the box the ✕ takes that place instead.
  assert.doesNotMatch(topBar({ ...DEFAULT_QUERY, q: 'pasta' }), /<kbd/);
});

const bar = (selection: Selection, total: number) =>
  render(createElement(BulkBar, { selection, query: DEFAULT_QUERY, total, onClear: nothing }));
const ticked = (n: number) => setMany(emptySelection(), Array.from({ length: n }, (_, i) => i + 1), true);
/** The opening tags of the bulk bar's one-click actions, by their text. */
const oneClickButtons = (html: string) =>
  ['Mark watched', 'Mark unwatched', 'Download'].map((name) =>
    html.match(new RegExp(`(<button [^>]*>)(?:<svg(?:(?!</svg>).)*</svg>)?${name}</button>`, 's'))?.[1] ?? '',
  );

test('the one-click bulk actions run at once on a small selection, and ask first from fifty posts', () => {
  for (const button of oneClickButtons(bar(ticked(CONFIRM_AT - 1), 72_415))) {
    assert.ok(button !== '');
    assert.doesNotMatch(button, /aria-haspopup/);
  }
  for (const selection of [ticked(CONFIRM_AT), selectAll()]) {
    const buttons = oneClickButtons(bar(selection, 72_415));
    for (const button of buttons) assert.match(button, /aria-haspopup="dialog"[^>]*aria-expanded="false"/, button);
  }
  // A select-all over a three-post search asks nothing.
  for (const button of oneClickButtons(bar(selectAll(), 3))) assert.doesNotMatch(button, /aria-haspopup/);
});

test('Clear stays pinned at the end of the bulk bar, outside the actions that scroll sideways', () => {
  const html = bar(ticked(2), 100);
  const group = html.match(/^<div role="group" aria-label="Bulk actions" class="([^"]*)"><div class="([^"]*)">(.*)<\/div><button [^>]*class="([^"]*)"[^>]*>Clear<\/button><\/div>$/s);
  assert.ok(group, html);
  assert.doesNotMatch(group[1] ?? '', /overflow-x-auto/);
  assert.match(group[2] ?? '', /\boverflow-x-auto\b/);
  assert.match(group[3] ?? '', />Move to Trash<\/button>$/);
  assert.match(group[4] ?? '', /\btap-target\b/);
});

test('a search that finds nothing in a view offers to search all posts with it kept, then to clear the filters', () => {
  const empty = (query: LibraryQuery, onShowAll?: () => void) =>
    render(createElement(EmptyLibrary, { query, filtered: true, onClearFilters: nothing, onShowAll }));
  const html = empty({ ...DEFAULT_QUERY, q: 'وصفة' }, nothing);
  assert.match(html, /Nothing in Unwatched matches “<bdi dir="auto">وصفة<\/bdi>”\./);
  const buttons = [...html.matchAll(/<button [^>]*class="([^"]*)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(buttons.map(([name]) => name), ['Search all posts', 'Clear filters']);
  assert.match(buttons[0]?.[1] ?? '', /\bbg-accent\b/);
  assert.doesNotMatch(buttons[1]?.[1] ?? '', /\bbg-accent\b/);
  // In All (no onShowAll) Clear filters is the one button, and the main one.
  const all = empty({ ...DEFAULT_QUERY, view: 'all', q: 'pasta' });
  assert.deepEqual([...all.matchAll(/<button [^>]*class="([^"]*)"[^>]*>([^<]*)<\/button>/g)].map((m) => m[2]), ['Clear filters']);
  assert.match(all, /class="[^"]*\bbg-accent\b[^"]*">Clear filters/);
});

const counts: SidebarCounts = {
  total: 72_400,
  unwatched: 60_055,
  watched: 12_345,
  trashed: 0,
  removed: 0,
  downloaded: 1_234,
  downloadedBytes: 12_300_000_000,
  labels: {},
  folders: {},
};

test('the progress strip fits a phone: the sentence gives way, the downloads part and then the bar drop out', () => {
  const html = render(createElement(ProgressStrip, { query: DEFAULT_QUERY }), (client) => client.setQueryData(queryKeys.counts, counts));
  const sentence = html.match(/^<div [^>]*><span class="([^"]*)">([^<]*)<span class="([^"]*)">([^<]*)<\/span><\/span>/);
  assert.ok(sentence, html);
  for (const c of ['min-w-0', 'truncate']) assert.ok((sentence[1] ?? '').split(' ').includes(c), sentence[1]);
  assert.doesNotMatch(sentence[1] ?? '', /whitespace-nowrap/);
  assert.match(sentence[2] ?? '', /watched · 17%$/);
  assert.equal(sentence[3], 'max-md:hidden');
  assert.match(sentence[4] ?? '', /^ · .*downloaded/);
  assert.match(html, /role="progressbar"[^>]*class="[^"]*\bmax-\[23rem\]:hidden\b/);
  // Nothing downloaded: no part to hide.
  const none = render(createElement(ProgressStrip, { query: DEFAULT_QUERY }), (client) =>
    client.setQueryData(queryKeys.counts, { ...counts, downloaded: 0, downloadedBytes: 0 }),
  );
  assert.doesNotMatch(none, /max-md:hidden/);
});

test('a focused field (the search box, the dates, the selects) has a full accent border, which stands out at 3:1', () => {
  const tokens = fieldClass.split(' ');
  assert.ok(tokens.includes('focus:border-accent'), fieldClass);
  assert.ok(!tokens.some((t) => t.startsWith('focus:border-accent/')), fieldClass);
});
