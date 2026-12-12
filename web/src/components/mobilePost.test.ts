import './testTsx.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, createRef } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { card } from '../api/testFixtures.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import * as viewer from './postViewerClasses.ts';

// The open post and Triage on a phone (M2), and touch polish (M4), rendered with react-dom/server or read from the
// class lists. Below `md` the post and Triage scroll as one page under a pinned header; on a touch screen the icon
// buttons are at least 44×44 px to tap; the edges keep clear of the notch and the home bar. At `md` and up, and with a
// mouse, every class that was there is there, and nothing else applies: the phone parts are `max-md:` scoped, the touch
// parts `(pointer: coarse)` scoped (the `tap-target` utility and `pointer-coarse:`).

const { PostViewerBody } = await import('./PostViewerBody.tsx');
const { PostTile } = await import('./PostTile.tsx');
const { ListRow } = await import('./ListRow.tsx');
const { TopBar } = await import('./TopBar.tsx');
const { FilterPanel } = await import('./FilterPanel.tsx');
const { FiltersSheet } = await import('./FiltersSheet.tsx');
const { PostNav } = await import('./PostNav.tsx');
const { KeyHelp } = await import('./triage/KeyHelp.tsx');
const { AppShell } = await import('./AppShell.tsx');
const { ACTION_BAR, ViewerActionBar } = await import('./ViewerActionBar.tsx');
const { ToastViewport } = await import('./Toast.tsx');

const render = (node: ReactNode) =>
  renderToString(
    createElement(
      QueryClientProvider,
      { client: createQueryClient(createToasts()) },
      createElement(MemoryRouter, null, node),
    ),
  ).replaceAll('<!-- -->', '');

const nothing = () => {};

/**
 * The app frame, rendered. Its theme switch reads the theme from the page as it first renders, so for that moment there
 * is a page whose <html> has the dark theme on.
 */
function renderShell(): string {
  const page = { documentElement: { classList: { contains: (name: string) => name === 'dark' } } };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  try {
    return render(createElement(AppShell, { topBar: createElement('i'), children: null }));
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
}
const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);
/** Whether a class only applies on a phone or on a touch screen. */
const phoneOrTouch = (token: string) => token.startsWith('max-md:') || token.startsWith('pointer-coarse:') || token === 'tap-target';
/** The classes that apply at `md` and up with a mouse, in order. */
const desktop = (classes: string) => tokens(classes).filter((token) => !phoneOrTouch(token));
/** The class attribute of each element whose opening tag matches. */
const classesOf = (html: string, tag: RegExp) =>
  [...html.matchAll(new RegExp(tag.source, 'g'))].map((match) => match[0].match(/class="([^"]*)"/)?.[1] ?? '');

// The class lists at md and up (as restyled by the UI redesign), which the phone layout must leave exactly as they are.
const BEFORE = {
  POPUP_FRAME:
    'relative flex size-full flex-col overflow-hidden bg-surface text-fg outline-none! min-[900px]:h-[min(90vh,900px)] min-[900px]:w-[95vw] min-[900px]:max-w-[1100px] min-[900px]:rounded-2xl min-[900px]:border min-[900px]:border-line min-[900px]:shadow-float motion-safe:animate-popup-in',
  POPUP_HEADER: 'flex shrink-0 items-center gap-2 border-b border-line ps-4 pe-2 py-2',
  HEADER_ACTION:
    'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg text-lg leading-none text-muted hover:bg-raised hover:text-fg',
  POPUP_BODY: 'flex min-h-0 flex-1 flex-col min-[900px]:flex-row',
  POPUP_MEDIA: 'h-[60vh] shrink-0 bg-black text-white min-[900px]:h-auto min-[900px]:min-w-0 min-[900px]:flex-1',
  DETAILS:
    'min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line p-4 min-[900px]:w-[400px] min-[900px]:flex-none min-[900px]:border-s min-[900px]:border-t-0',
  TRIAGE_ROOT: 'flex h-dvh flex-col bg-canvas text-fg outline-none!',
  TRIAGE_HEADER: 'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface ps-2 pe-3 py-2',
  TRIAGE_HEADER_LINK:
    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg ps-2 pe-2 text-sm text-muted hover:bg-raised hover:text-fg',
  TRIAGE_BODY: 'flex h-full min-h-0 flex-col',
  TRIAGE_ROW: 'flex min-h-0 flex-1 flex-col min-[900px]:flex-row',
  TRIAGE_MEDIA: 'h-[55vh] shrink-0 bg-black text-white min-[900px]:h-auto min-[900px]:min-w-0 min-[900px]:flex-1',
} as const;

test('at md and up the post and Triage keep every class they had, and nothing else applies', () => {
  for (const [name, before] of Object.entries(BEFORE)) {
    assert.deepEqual(desktop(viewer[name as keyof typeof BEFORE]), tokens(before), name);
  }
});

test('on a phone the post scrolls as one page: media at most 70% of the screen, then the details in the flow', () => {
  // The header stays out of the scrolling box, so it stays pinned; the box under it scrolls.
  assert.ok(tokens(viewer.POPUP_FRAME).includes('flex-col'));
  for (const token of ['max-md:overflow-y-auto', 'max-md:overscroll-contain']) {
    assert.ok(tokens(viewer.POPUP_BODY).includes(token), token);
    assert.ok(tokens(viewer.TRIAGE_BODY).includes(token), token);
  }
  for (const media of [viewer.POPUP_MEDIA, viewer.TRIAGE_MEDIA]) assert.ok(tokens(media).includes('max-md:h-[70dvh]'));
  // The details take their own height and scroll with the page rather than in a thin strip of their own.
  for (const token of ['max-md:flex-none', 'max-md:overflow-visible']) assert.ok(tokens(viewer.DETAILS).includes(token), token);
  assert.ok(tokens(viewer.TRIAGE_ROW).includes('max-md:flex-none'));

  const html = render(
    createElement(PostViewerBody, {
      kind: 'popup',
      media: createElement('i', { id: 'media' }),
      details: createElement('i', { id: 'details' }),
      detailsKey: 1,
    }),
  );
  assert.equal(html.match(/^<div class="([^"]*)"/)?.[1], viewer.POPUP_BODY);
  assert.match(html, new RegExp(`^<div class="[^"]*"><div class="${escape(viewer.POPUP_MEDIA)}"><i id="media"></i></div><div class="${escape(viewer.DETAILS)}"><i id="details"></i></div></div>$`));
});

test("on a phone Triage's Up next comes after the details, inside the page that scrolls, so it never covers them", () => {
  const html = render(
    createElement(PostViewerBody, {
      kind: 'triage',
      media: createElement('i', { id: 'media' }),
      details: createElement('i', { id: 'details' }),
      detailsKey: 1,
      detailsBusy: true,
      upNext: createElement('nav', { id: 'up-next' }),
    }),
  );
  assert.equal(html.match(/^<div class="([^"]*)"/)?.[1], viewer.TRIAGE_BODY);
  // The outer box is the page that scrolls on a phone; the strip is its last child, after the media and the details.
  assert.ok(tokens(viewer.TRIAGE_BODY).includes('max-md:overflow-y-auto'));
  assert.ok(tokens(viewer.TRIAGE_ROW).includes('max-md:flex-none'));
  assert.match(
    html,
    new RegExp(
      `^<div class="[^"]*"><div class="${escape(viewer.TRIAGE_ROW)}"><div class="${escape(viewer.TRIAGE_MEDIA)}"><i id="media"></i></div><div aria-busy="true" class="${escape(viewer.DETAILS)}"><i id="details"></i></div></div><nav id="up-next"></nav></div>$`,
    ),
  );
});

const post = card(42, {
  shortcode: 'DeqVE3EZnHH',
  url: 'https://www.instagram.com/p/DeqVE3EZnHH/',
  ownerUsername: 'chef_ali',
  captionPreview: 'pasta',
  savedAt: 1_700_000_000,
  thumbVersion: 1,
  igStatus: 'ok',
});

test('on a touch screen every icon button has a 44×44 px hit area: tile, list, chips, popup and Triage headers', () => {
  const tile = render(createElement(PostTile, { post, search: '', labels: new Map(), onToggleWatched: nothing }));
  const tileButtons = classesOf(tile, /<button [^>]*>/);
  assert.equal(tileButtons.length, 5, 'watched, labels, folders, download, more');
  for (const classes of tileButtons) assert.ok(tokens(classes).includes('tap-target'), classes);
  // Spaced so that the hit areas of the stacked 32 px buttons do not overlap.
  assert.match(tile, /class="[^"]*\bpointer-coarse:gap-3\b[^"]*"><button/);
  // A touch screen has no hover and a tap opens the post at once, so there the column always shows and its buttons
  // take taps; with a mouse they still wait for hover or focus.
  const column = tile.match(/class="([^"]*)"><button/)?.[1] ?? '';
  assert.ok(tokens(column).includes('pointer-coarse:opacity-100'), column);
  assert.ok(tokens(column).includes('opacity-0'), column);
  for (const classes of tileButtons) {
    assert.ok(tokens(classes).includes('pointer-coarse:pointer-events-auto'), classes);
    assert.ok(tokens(classes).includes('pointer-events-none'), classes);
  }
  // On a touch screen only two show, so a small tile is not covered in buttons: watched, and ⋯ for the rest. With a
  // mouse the four quick actions show (on hover) and the ⋯ does not.
  const [watchedButton, labelsButton, foldersButton, downloadButton, moreButton] = tileButtons.map(tokens);
  for (const classes of [watchedButton, labelsButton, foldersButton, downloadButton]) assert.ok(classes?.includes('grid'), classes?.join(' '));
  assert.ok(!watchedButton?.includes('pointer-coarse:hidden'));
  for (const classes of [labelsButton, foldersButton, downloadButton]) assert.ok(classes?.includes('pointer-coarse:hidden'), classes?.join(' '));
  assert.ok(moreButton?.includes('hidden') && moreButton.includes('pointer-coarse:grid'), moreButton?.join(' '));
  assert.match(tile, /<button [^>]*aria-haspopup="dialog"[^>]*aria-label="More actions"/);

  const row = render(createElement(ListRow, { post, search: '', labels: new Map(), folders: new Map(), onToggleSelected: nothing, onToggleWatched: nothing, selected: false, top: 0, index: 0 }));
  const watched = classesOf(row, /<button [^>]*aria-pressed[^>]*>/);
  assert.equal(watched.length, 1);
  assert.ok(tokens(watched[0]).includes('tap-target'));

  const bar = render(createElement(TopBar, { query: DEFAULT_QUERY, setQuery: nothing, layout: 'grid', onLayoutChange: nothing, onClearFilters: nothing }));
  // Filters, and Sort & group and Triage, which are their icons alone between md and lg (a tablet).
  const barButtons = classesOf(bar, /<button [^>]*aria-haspopup="dialog"[^>]*>/);
  assert.equal(barButtons.length, 2);
  for (const classes of barButtons) assert.ok(tokens(classes).includes('tap-target'), classes);
  assert.ok(tokens(bar.match(/<a [^>]*class="([^"]*)"[^>]*>(?:(?!<\/a>).)*Triage<\/span><\/a>/s)?.[1] ?? '').includes('tap-target'), 'Triage');
  const panel = render(createElement(FilterPanel, { query: { ...DEFAULT_QUERY, savedFrom: 1_700_000_000 }, setQuery: nothing }));
  const chips = panel.match(/>Type<\/h3><\/div><div [^>]*>(.*?)<\/div>/)?.[1] ?? '';
  const chipClasses = classesOf(chips, /<button [^>]*>/);
  assert.ok(chipClasses.length >= 3);
  for (const classes of chipClasses) assert.ok(tokens(classes).includes('tap-target'), classes);
  assert.ok(tokens(classesOf(panel, /<button [^>]*>Clear dates/)[0] ?? '').includes('tap-target'), 'Clear dates');
  // The accounts' segments are 44 px tall on a touch screen.
  assert.match(panel, /<input type="radio"[^>]*><span class="[^"]*\bpointer-coarse:h-11\b/);

  const nav = render(createElement(PostNav, { position: { number: 2, total: 9 }, loading: false, hasPrev: true, hasNext: true, busy: false, onStep: nothing }));
  const steps = classesOf(nav, /<button [^>]*>/);
  assert.equal(steps.length, 2);
  for (const classes of steps) assert.ok(tokens(classes).includes('tap-target'), classes);

  const help = classesOf(render(createElement(KeyHelp)), /<button [^>]*>/);
  assert.ok(tokens(help[0] ?? '').includes('tap-target'));

  // The popup's Open on Instagram and close, Triage's Library and Open on Instagram (their call sites are pinned below).
  assert.ok(tokens(viewer.HEADER_ACTION).includes('tap-target'));
  assert.ok(tokens(viewer.TRIAGE_HEADER_LINK).includes('tap-target'));
  // The popup header's 32 px buttons are 12 px apart on a touch screen, so their 44 px hit areas do not overlap.
  assert.ok(tokens(viewer.POPUP_HEADER).includes('pointer-coarse:gap-3'));

  const shell = renderShell();
  const menu = classesOf(shell, /<button [^>]*aria-label="Menu"[^>]*>/);
  assert.ok(tokens(menu[0] ?? '').includes('tap-target'));
});

test('the tap-target utility gives a 44 px hit box only on a coarse pointer', () => {
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  const utility = css.match(/@utility tap-target \{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.match(utility, /^\s*@media \(pointer: coarse\) \{/);
  // The button anchors the box, and the box is generated and taken out of the flow.
  const coarse = utility.replace(/&::after \{[^}]*\}/, '');
  assert.match(coarse, /\bposition: relative;/);
  const after = utility.match(/&::after \{([^}]*)\}/)?.[1] ?? '';
  assert.match(after, /\bcontent: '';/);
  assert.match(after, /\bposition: absolute;/);
  assert.match(after, /min-width: 44px;[^}]*min-height: 44px;/);
});

/** How many times a piece of text appears in another. */
const count = (text: string, piece: string) => text.split(piece).length - 1;

test('the popup and Triage use the phone and touch class lists where they matter', () => {
  const popup = readFileSync(new URL('./PostPopup.tsx', import.meta.url), 'utf8');
  assert.equal(count(popup, 'className={POPUP_FRAME}'), 1, 'the frame');
  assert.equal(count(popup, '<header className={POPUP_HEADER}>'), 1, 'the pinned header');
  // Open on Instagram (larger from lg) and close.
  assert.equal(count(popup, 'className={`${HEADER_ACTION} lg:'), 1, 'Open on Instagram');
  assert.equal(count(popup, 'className={HEADER_ACTION}'), 1, 'close');
  assert.match(popup, /<PostViewerBody\s+kind="popup"/);
  assert.ok(!popup.includes('h-[60vh]'), 'no media box of its own');

  const triage = readFileSync(new URL('../pages/TriagePage.tsx', import.meta.url), 'utf8');
  assert.equal(count(triage, 'className={TRIAGE_ROOT}'), 1, 'the page');
  assert.equal(count(triage, '<header className={TRIAGE_HEADER}>'), 1, 'the pinned header');
  assert.equal(count(triage, 'className={TRIAGE_HEADER_LINK}'), 2, 'Library and Open on Instagram');
  assert.match(triage, /<PostViewerBody\s+kind="triage"[\s\S]*?\bupNext=\{<UpcomingStrip\b[\s\S]*?\/>/);
  assert.ok(!triage.includes('h-[55vh]'), 'no media box of its own');
});

test('the page reaches under the notch, and the pinned bars, drawer, sheet, toasts and popup pad by the safe areas', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="viewport" content="[^"]*\bviewport-fit=cover\b[^"]*"/);

  // On a phone, and on any touch screen (an iPad held wide is past `md`).
  const sides = [
    'max-md:pl-[env(safe-area-inset-left)]',
    'max-md:pr-[env(safe-area-inset-right)]',
    'pointer-coarse:pl-[env(safe-area-inset-left)]',
    'pointer-coarse:pr-[env(safe-area-inset-right)]',
  ];
  const top = 'max-md:pt-[calc(0.5rem+env(safe-area-inset-top))]';

  // The library: the header pads its top; the page frame its sides; the drawer its top, bottom and outer side.
  const shell = renderShell();
  const frame = shell.match(/^<div class="([^"]*)"/)?.[1] ?? '';
  for (const side of sides) assert.ok(tokens(frame).includes(side), side);
  const header = classesOf(shell, /<header [^>]*>/)[0] ?? '';
  assert.ok(tokens(header).includes(top));
  const drawer = classesOf(shell, /<aside [^>]*>/)[0] ?? '';
  for (const pad of [
    'max-md:pt-[env(safe-area-inset-top)]',
    'max-md:pb-[env(safe-area-inset-bottom)]',
    'max-md:ltr:pl-[env(safe-area-inset-left)]',
    'max-md:rtl:pr-[env(safe-area-inset-right)]',
  ])
    assert.ok(tokens(drawer).includes(pad), pad);

  // The filters sheet: the bottom (from 8a) and both sides.
  const sheet = render(createElement(FiltersSheet, { onClose: nothing, opener: createRef<HTMLButtonElement>(), children: null }));
  const dialog = classesOf(sheet, /<div [^>]*role="dialog"[^>]*>/)[0] ?? '';
  for (const pad of ['pb-[max(1rem,env(safe-area-inset-bottom))]', 'pl-[max(1rem,env(safe-area-inset-left))]', 'pr-[max(1rem,env(safe-area-inset-right))]'])
    assert.ok(tokens(dialog).includes(pad), pad);
  assert.ok(tokens(classesOf(sheet, /<button [^>]*>/)[0] ?? '').includes('tap-target'), 'the sheet’s close button');

  // The toasts, above the home bar and clear of the side the notch is on.
  // (The markup spells the `&` of the thumb bar's variant as `&amp;`.)
  const toasts = (classesOf(render(createElement(ToastViewport)), /<div [^>]*role="status"[^>]*>/)[0] ?? '').replaceAll('&amp;', '&');
  for (const pad of [
    'max-md:bottom-[calc(1rem+env(safe-area-inset-bottom))]',
    'max-md:ltr:right-[calc(1rem+env(safe-area-inset-right))]',
    'max-md:rtl:left-[calc(1rem+env(safe-area-inset-left))]',
    // While the popup's or Triage's thumb bar is on screen, above it instead: 0.75rem over its top edge.
    'max-md:[body:has([data-thumb-bar])_&]:bottom-[calc(4rem+1px+max(0.5rem,env(safe-area-inset-bottom)))]',
  ])
    assert.ok(tokens(toasts).includes(pad), pad);
  assert.match(render(createElement(ViewerActionBar, { nav: null, watched: false, onToggleWatched: nothing })), /^<div [^>]*data-thumb-bar=""/);

  // The popup and Triage: sides on the frame, top on the pinned header, bottom on the thumb bar under the page that
  // scrolls (M5), and not on the page as well, which would leave the home bar's height empty above the bar.
  for (const side of sides) {
    assert.ok(tokens(viewer.POPUP_FRAME).includes(side), side);
    assert.ok(tokens(viewer.TRIAGE_ROOT).includes(side), side);
  }
  assert.ok(tokens(viewer.POPUP_HEADER).includes(top));
  assert.ok(tokens(viewer.TRIAGE_HEADER).includes(top));
  assert.ok(tokens(ACTION_BAR).includes('pb-[max(0.5rem,env(safe-area-inset-bottom))]'));
  for (const body of [viewer.POPUP_BODY, viewer.TRIAGE_BODY]) assert.ok(!body.includes('safe-area-inset-bottom'), body);
});

test('an iPhone turned sideways (the desktop layout, on a touch screen) keeps the popup and Triage clear of the island', () => {
  // Both sides, since the phone can be turned either way; `env()` is 0 on a Mac, so the desktop does not move.
  for (const side of ['pointer-coarse:pl-[env(safe-area-inset-left)]', 'pointer-coarse:pr-[env(safe-area-inset-right)]']) {
    assert.ok(tokens(viewer.POPUP_FRAME).includes(side), side);
    assert.ok(tokens(viewer.TRIAGE_ROOT).includes(side), side);
  }
});

test("on a phone the position shows its number only, so the header keeps room for the @owner or the list's name", () => {
  const nav = render(createElement(PostNav, { position: { number: 12_345, total: 72_400 }, loading: false, hasPrev: true, hasNext: true, busy: false, onStep: nothing }));
  // Read out whole (the live region holds the hidden part too), shown whole from `sm`.
  assert.match(nav, /<span aria-live="polite" aria-atomic="true" class="[^"]*">12,345<span class="max-sm:sr-only"> of 72,400<\/span><\/span>/);
  const live = nav.match(/<span aria-live="polite"[^>]*class="([^"]*)"/)?.[1] ?? '';
  assert.ok(tokens(live).includes('sm:min-w-14') && !tokens(live).includes('min-w-14'), live);
  // The key help, of no use without a keyboard, is not in a phone's header at all.
  const help = classesOf(render(createElement(KeyHelp)), /<button [^>]*>/)[0] ?? '';
  assert.ok(tokens(help).includes('max-md:hidden'), help);
  // The popup's kind badge keeps its icon; its word is for screen readers only below `sm` (M2 keeps the type there).
  const popup = readFileSync(new URL('./PostPopup.tsx', import.meta.url), 'utf8');
  assert.match(popup, /<KindIcon kind=\{loaded\.kind\} className="size-3" \/>\s*(?:\{\/\*[^]*?\*\/\}\s*)?<span className="max-sm:sr-only">\{POST_KIND\[loaded\.kind\]\.name\}<\/span>/);
});

test('on a phone inputs, selects and text areas are at least 16 px, so Safari does not zoom in on focus', () => {
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  // Outside any layer, so it wins over the `text-sm` and `text-xs` utilities; only below md (48rem, Tailwind's max-md).
  const rule = css.match(/\n@media \(width < 48rem\) \{\s*input,\s*select,\s*textarea \{\s*font-size: 16px;\s*\}\s*\}/);
  assert.ok(rule, 'an unlayered 16 px rule for input, select and textarea below 48rem');
});

/** A class list as a literal piece of a regular expression. */
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
