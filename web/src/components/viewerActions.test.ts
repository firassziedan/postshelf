import './testTsx.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import type { PostDetail } from '../../../shared/types.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';

// What the post popup and Triage share: the phone's thumb bar (M5), the key help, and the details' keys (UX-8).

const { ViewerActionBar, ACTION_BAR } = await import('./ViewerActionBar.tsx');
const { KeyHelp, keyHelpRows } = await import('./triage/KeyHelp.tsx');
const { PostDetails } = await import('./PostDetails.tsx');

const render = (node: ReactNode) =>
  renderToString(
    createElement(QueryClientProvider, { client: createQueryClient(createToasts()) }, createElement(MemoryRouter, null, node)),
  ).replaceAll('<!-- -->', '');
const nothing = () => {};
const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);
/** Each button's opening tag. */
const buttons = (html: string) => html.match(/<button [^>]*>/g) ?? [];
const nav = (over: { hasPrev?: boolean; hasNext?: boolean; busy?: boolean } = {}) => ({
  hasPrev: true,
  hasNext: true,
  busy: false,
  onStep: nothing,
  ...over,
});

test('the thumb bar holds Prev, Watched and Next, each named, in that order', () => {
  const html = render(createElement(ViewerActionBar, { nav: nav(), watched: false, onToggleWatched: nothing }));
  const tags = buttons(html);
  assert.equal(tags.length, 3);
  assert.match(tags[0] ?? '', /aria-label="Previous post"/);
  assert.match(html, /<button [^>]*aria-pressed="false"[^>]*>.*Watched<\/button>/);
  assert.match(tags[2] ?? '', /aria-label="Next post"/);
  // In a group with a name of its own, so a screen reader says what the three are.
  assert.match(html, /^<div role="group" aria-label="Post actions"/);
  // Nothing is disabled in the middle of the list.
  assert.ok(!html.includes(' aria-disabled='));
});

test("the thumb bar's Watched says whether the post is watched, and waits while the post loads", () => {
  const watched = render(createElement(ViewerActionBar, { nav: nav(), watched: true, onToggleWatched: nothing }));
  assert.match(watched, /<button [^>]*aria-pressed="true"[^>]*>/);
  const loading = buttons(render(createElement(ViewerActionBar, { nav: nav(), watched: null, onToggleWatched: nothing })));
  assert.match(loading[1] ?? '', /aria-pressed="false"/);
  assert.match(loading[1] ?? '', /aria-disabled="true"/);
});

test("the thumb bar's Prev and Next are aria-disabled at the ends of the list and while a step is under way", () => {
  const first = buttons(render(createElement(ViewerActionBar, { nav: nav({ hasPrev: false }), watched: false, onToggleWatched: nothing })));
  assert.match(first[0] ?? '', /aria-disabled="true"/);
  assert.doesNotMatch(first[2] ?? '', / aria-disabled=/);
  const last = buttons(render(createElement(ViewerActionBar, { nav: nav({ hasNext: false }), watched: false, onToggleWatched: nothing })));
  assert.doesNotMatch(last[0] ?? '', / aria-disabled=/);
  assert.match(last[2] ?? '', /aria-disabled="true"/);
  // Not `disabled`, which would drop the keyboard from a button that has reached the end.
  for (const tag of [...first, ...last]) assert.doesNotMatch(tag, /\sdisabled=/);
  const busy = buttons(render(createElement(ViewerActionBar, { nav: nav({ busy: true }), watched: false, onToggleWatched: nothing })));
  assert.match(busy[0] ?? '', /aria-disabled="true"/);
  assert.match(busy[2] ?? '', /aria-disabled="true"/);
  assert.doesNotMatch(busy[1] ?? '', / aria-disabled=/, 'Watched still works');
});

test('the thumb bar has no Prev or Next for a post whose place in the list is unknown', () => {
  const html = render(createElement(ViewerActionBar, { nav: null, watched: false, onToggleWatched: nothing }));
  assert.equal(buttons(html).length, 1);
  assert.ok(!html.includes('Previous post') && !html.includes('Next post'));
});

test('the thumb bar is for a phone only: 44 px buttons, clear of the home bar, gone from md up', () => {
  const bar = tokens(ACTION_BAR);
  assert.ok(bar.includes('md:hidden'));
  assert.ok(bar.includes('pb-[max(0.5rem,env(safe-area-inset-bottom))]'));
  assert.ok(bar.includes('shrink-0'), 'pinned: it does not give way to the page that scrolls');
  for (const tag of buttons(render(createElement(ViewerActionBar, { nav: nav(), watched: false, onToggleWatched: nothing }))))
    assert.ok(tokens(tag.match(/class="([^"]*)"/)?.[1] ?? '').includes('h-11'), tag);
});

test('the key help lists the same keys in Triage and the popup, and only Escape differs', () => {
  const triage = keyHelpRows('Back to the library');
  const popup = keyHelpRows('Close');
  assert.deepEqual(
    triage.map(([keys]) => keys),
    ['← →', 'Shift ← →', 'W', 'D', 'L', 'F', 'N', 'O', 'Esc'],
  );
  assert.deepEqual(popup.slice(0, -1), triage.slice(0, -1));
  assert.deepEqual(popup.at(-1), ['Esc', 'Close']);
  assert.deepEqual(triage.at(-1), ['Esc', 'Back to the library']);
});

test("the key help's button takes the viewer's extra classes, and stays as it was without them", () => {
  const plain = buttons(render(createElement(KeyHelp)))[0] ?? '';
  const popup = buttons(render(createElement(KeyHelp, { escapeText: 'Close', className: 'pointer-coarse:hidden' })))[0] ?? '';
  const classes = (tag: string) => tokens(tag.match(/class="([^"]*)"/)?.[1] ?? '');
  assert.ok(!plain.includes('pointer-coarse:hidden'));
  assert.deepEqual(classes(popup), [...classes(plain), 'pointer-coarse:hidden']);
  assert.match(plain, /aria-haspopup="dialog"/, 'so the shortcuts wait while it is open (see openPickerButton)');
});

const detail: PostDetail = {
  id: 42,
  shortcode: 'DeqVE3EZnHH',
  url: 'https://www.instagram.com/p/DeqVE3EZnHH/',
  kind: 'reel',
  ownerPostCount: 0,
  ownerUsername: 'chef_ali',
  captionPreview: 'pasta',
  savedAt: 1_700_000_000,
  watched: false,
  removed: false,
  hasNote: false,
  labelIds: [],
  folderIds: [],
  thumbVersion: 1,
  downloadState: 'none',
  igStatus: 'ok',
  isPrivate: null,
  mediaType: null,
  caption: 'باستا #pasta #عشاء',
  ownerName: 'Ali',
  ownerUrl: null,
  hashtags: ['pasta', 'عشاء'],
  note: '',
  watchedAt: null,
  removedAt: null,
  takenAt: null,
  durationS: null,
  carouselCount: null,
  downloadError: null,
  downloadBytes: null,
  downloadedAt: null,
};

test("the details' picker buttons name their keys, and are 44 px to tap on a touch screen", () => {
  const html = render(createElement(PostDetails, { post: detail, onSearchTag: nothing, onOpenProfile: nothing }));
  const labels = html.match(/<button [^>]*>Add labels<\/button>/)?.[0] ?? '';
  const folders = html.match(/<button [^>]*>Add to folders<\/button>/)?.[0] ?? '';
  assert.match(labels, /aria-keyshortcuts="L"/);
  assert.match(labels, /title="Add labels \(L\)"/);
  assert.match(folders, /aria-keyshortcuts="F"/);
  for (const tag of [labels, folders]) assert.ok(tokens(tag.match(/class="([^"]*)"/)?.[1] ?? '').includes('tap-target'), tag);
  assert.match(html, /<textarea [^>]*aria-keyshortcuts="N"/);
});

test('on a touch screen the hashtags are taller and further apart, and Watched hints at no key', () => {
  const html = render(createElement(PostDetails, { post: detail, onSearchTag: nothing, onOpenProfile: nothing }));
  const list = html.match(/<ul aria-label="Hashtags" class="([^"]*)"/)?.[1] ?? '';
  assert.ok(tokens(list).includes('pointer-coarse:gap-2'), list);
  const tags = html.match(/<button [^>]*title="Search for #[^"]*"[^>]*>/g) ?? [];
  assert.equal(tags.length, 2);
  for (const tag of tags) assert.ok(tokens(tag.match(/class="([^"]*)"/)?.[1] ?? '').includes('pointer-coarse:py-2'), tag);
  // Still RTL-correct: each hashtag is its own isolated run.
  assert.match(html, /<bdi dir="auto">#عشاء<\/bdi>/);
  assert.match(html, /<kbd aria-hidden="true" class="[^"]*\bpointer-coarse:hidden\b[^"]*">W<\/kbd>/);
});

test("the popup answers to Triage's keys, works the details by them, and has the key help and the thumb bar", () => {
  const popup = readFileSync(new URL('./PostPopup.tsx', import.meta.url), 'utf8');
  assert.match(popup, /useShortcutKeys\(\{ root: dialog, decide: triageKeyAction, phaseOf: triageKeyPhase, act \}\)/);
  assert.match(popup, /if \(action === 'exit'\) return close\(\);/);
  assert.match(popup, /<PostDetails key=\{loaded\.id\} post=\{loaded\} commands=\{details\}/);
  // D acts as the Download (or Retry) button does: nothing while the post is queued, downloading or downloaded.
  assert.ok(
    popup.includes("if ((state === 'none' || state === 'failed') && !download.isPending) download.mutate(loaded.id);"),
    'download',
  );
  for (const [action, call] of [
    ['labels', 'details.current?.openLabels()'],
    ['folders', 'details.current?.openFolders()'],
    ['note', 'details.current?.focusNote()'],
  ])
    assert.ok(popup.includes(`action === '${action}') ${call}`), action);
  assert.match(popup, /<KeyHelp escapeText="Close" className="pointer-coarse:hidden" \/>\s*<button\s+ref=\{closeButton\}/);
  assert.match(popup, /aria-keyshortcuts="O"/);
  // The bar is inside the dialog, after the page that scrolls, so Tab reaches it and it stays pinned under the page.
  assert.match(popup, /<PostViewerBody[\s\S]*?\/>\s*\{\/\*[^]*?\*\/\}\s*\{state !== 'failed' && \(\s*<ViewerActionBar\b[\s\S]*?\/>\s*\)\}\s*<\/div>\s*<\/div>,/);
  // Tab skips what is not drawn at this width (the bar on a Mac, the key help on a touch screen).
  assert.match(popup, /const items = tabbable\(box\);/);

  const triage = readFileSync(new URL('../pages/TriagePage.tsx', import.meta.url), 'utf8');
  assert.match(triage, /<main className="min-h-0 flex-1">\{content\}<\/main>\s*\{\/\*[^]*?\*\/\}\s*\{shown !== null && \(\s*<ViewerActionBar\b/);
});
