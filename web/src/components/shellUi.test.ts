import './testTsx.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';
import { countClass, rowClass } from './sidebarStyles.ts';

// The app frame, the sidebar and the small pieces it and the pickers share: a way past the sidebar for the keyboard,
// 44 px targets on a touch screen (M4) with the desktop classes left as they were, toasts that stay while in use, and
// light-theme colours that meet WCAG AA where they carry meaning.

const { AppShell, MAIN_ID, skipToMain } = await import('./AppShell.tsx');
const { NameForm } = await import('./NameForm.tsx');
const { ColorSwatches } = await import('./ColorSwatches.tsx');
const { holdWhileUsed } = await import('./Toast.tsx');

const render = (node: ReactNode) =>
  renderToString(
    createElement(QueryClientProvider, { client: createQueryClient(createToasts()) }, createElement(MemoryRouter, null, node)),
  ).replaceAll('<!-- -->', '');

/** The app frame, rendered, on a page whose <html> has the light theme (the theme switch reads it as it renders). */
function renderShell(): string {
  const page = { documentElement: { classList: { contains: () => false } } };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  try {
    return render(createElement(AppShell, { topBar: createElement('i'), children: createElement('p', null, 'posts') }));
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
}

const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);
/** The classes that apply with a mouse, in order: touch-only ones left out. */
const withMouse = (classes: string) => tokens(classes).filter((token) => !token.startsWith('pointer-coarse:'));
/** The class attribute of each element whose opening tag matches. */
const classesOf = (html: string, tag: RegExp) =>
  [...html.matchAll(new RegExp(tag.source, 'g'))].map((match) => match[0].match(/class="([^"]*)"/)?.[1] ?? '');
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the first thing Tab reaches is a Skip to content button, out of sight until it has focus', () => {
  const shell = renderShell();
  // Right inside the frame, before the sidebar; a fixed box, so showing it does not move the layout.
  const first = shell.match(/^<div class="[^"]*"><div class="([^"]*)"><button ([^>]*)>(.*?)<\/button><\/div><aside /);
  assert.ok(first, 'the skip button comes first in the frame');
  const [, box, attributes, text] = first;
  assert.ok(tokens(box ?? '').includes('fixed'), box);
  const button = attributes?.match(/class="([^"]*)"/)?.[1] ?? '';
  for (const token of ['sr-only', 'focus:not-sr-only', 'bg-accent', 'text-on-accent']) assert.ok(tokens(button).includes(token), token);
  assert.match(text ?? '', />Skip to content</);
  // A button, not a `#main` link: a hash would be a router navigation (a history entry, the drawer closing).
  assert.match(attributes ?? '', /type="button"/);
  assert.doesNotMatch(attributes ?? '', /href=/);
});

test('the main area has the id the skip button focuses, and focus by script only', () => {
  const shell = renderShell();
  const main = shell.match(/<main ([^>]*)>/)?.[1] ?? '';
  assert.match(main, new RegExp(`id="${MAIN_ID}"`));
  assert.match(main, /tabindex="-1"/);

  const focused: string[] = [];
  const page = {
    getElementById: (id: string) => (id === MAIN_ID ? { focus: () => focused.push(id) } : null),
  };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  try {
    skipToMain();
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
  assert.deepEqual(focused, [MAIN_ID]);
});

test('the main area never scrolls sideways, so a child too wide for a phone cannot make the page pan', () => {
  const main = classesOf(renderShell(), /<main [^>]*>/)[0] ?? '';
  assert.ok(tokens(main).includes('overflow-x-hidden'), main);
  assert.ok(tokens(main).includes('overflow-y-auto'), 'it still scrolls up and down');
  // Popovers are drawn on the page itself, outside main, so its clipping cannot cut one off.
  assert.match(source('./Popover.tsx'), /createPortal\([\s\S]*document\.body,\s*\)/);
});

test('on any touch screen the frame keeps its sides clear of the notch: a phone in landscape gets the desktop layout', () => {
  const frame = renderShell().match(/^<div class="([^"]*)"/)?.[1] ?? '';
  for (const side of [
    'max-md:pl-[env(safe-area-inset-left)]',
    'max-md:pr-[env(safe-area-inset-right)]',
    'pointer-coarse:pl-[env(safe-area-inset-left)]',
    'pointer-coarse:pr-[env(safe-area-inset-right)]',
  ])
    assert.ok(tokens(frame).includes(side), side);
});

test('on a touch screen the drawer rows, add buttons and theme switch are 44 px tall, and nothing changes with a mouse', () => {
  const row = 'flex min-w-0 items-center gap-2.5 rounded-lg ps-3 pe-2.5 py-1.5 text-sm';
  const before = { true: `${row} bg-accent/12 font-semibold text-accent`, false: `${row} text-fg/75 hover:bg-raised hover:text-fg` };
  for (const active of [true, false]) {
    assert.ok(tokens(rowClass(active)).includes('pointer-coarse:min-h-11'), `active ${active}`);
    assert.deepEqual(withMouse(rowClass(active)), tokens(before[`${active}`]));
  }
  assert.ok(!countClass.includes('pointer-coarse:'));

  const sidebar = source('./SidebarCollections.tsx');
  const add = sidebar.match(/const addButtonClass =\s*'([^']*)'/)?.[1] ?? '';
  assert.ok(tokens(add).includes('pointer-coarse:min-h-11'), add);
  const item = sidebar.match(/const item = '([^']*)'/)?.[1] ?? '';
  assert.ok(tokens(item).includes('pointer-coarse:min-h-11'), 'Rename and Delete in the ⋯ menu');
  const confirm = sidebar.match(/const confirmButtonClass = '([^']*)'/)?.[1] ?? '';
  assert.ok(tokens(confirm).includes('pointer-coarse:min-h-11'), 'Cancel and Delete in the confirmation');

  const theme = classesOf(renderShell(), /<button [^>]*aria-pressed[^>]*>/);
  assert.equal(theme.length, 2, 'Light and Dark');
  for (const classes of theme) assert.ok(tokens(classes).includes('pointer-coarse:min-h-11'), classes);
});

test("on a touch screen a folder's or label's ⋯ always shows, larger, and the count stays clear of it", () => {
  // The sidebar needs folder data in the query cache to render a row, so its source is read instead.
  const sidebar = source('./SidebarCollections.tsx');
  const menu = sidebar.match(/aria-label=\{`Options for \$\{name\}`\}[\s\S]*?className=\{`([^`]*)`\}/)?.[1] ?? '';
  for (const token of ['invisible', 'group-hover:visible', 'focus-visible:visible']) assert.ok(menu.includes(token), token);
  for (const token of ['pointer-coarse:[visibility:inherit]', 'pointer-coarse:size-9', 'pointer-coarse:end-0.5'])
    assert.ok(tokens(menu).includes(token), token);
  // Inherited, not forced: a child set to `visible` would show (to VoiceOver and Tab too) inside the closed phone drawer,
  // which hides itself with `visibility: hidden` (AppShell's `max-md:invisible`).
  assert.ok(!tokens(menu).includes('pointer-coarse:visible'), 'never forced visible');
  // A 36 px button 2 px from the end, inside the row's 44 px of end padding.
  assert.match(sidebar, /className=\{`\$\{rowClass\(active\)\} pe-8 pointer-coarse:pe-11`\}/);
});

test("on a touch screen the pickers' rows and their New… button are 44 px tall", () => {
  const picker = source('./PickerPopover.tsx');
  const buttons = [...picker.matchAll(/<button[\s\S]*?className="([^"]*)"/g)].map((match) => match[1] ?? '');
  assert.equal(buttons.length, 2, 'a choice, and New…');
  for (const classes of buttons) assert.ok(tokens(classes).includes('pointer-coarse:min-h-11'), classes);
});

test("on a touch screen the name form's Cancel and Add are 44 px tall, and stay as they were with a mouse", () => {
  const html = render(createElement(NameForm, { placeholder: 'Label name', onSubmit: async () => {}, onCancel: () => {} }));
  const [cancel, add] = classesOf(html, /<button [^>]*>/);
  for (const classes of [cancel, add]) assert.ok(tokens(classes ?? '').includes('pointer-coarse:min-h-11'), classes);
  assert.deepEqual(
    withMouse(cancel ?? '').sort(),
    tokens('rounded-md px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg').sort(),
  );
  assert.deepEqual(
    withMouse(add ?? '').sort(),
    tokens('rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-on-accent disabled:opacity-40').sort(),
  );
});

test('on a touch screen the color swatches are two rows of four, 44 px from one to the next', () => {
  const html = render(createElement(ColorSwatches, { value: '#ef4444', onChange: () => {} }));
  const group = classesOf(html, /<div [^>]*role="radiogroup"[^>]*>/)[0] ?? '';
  for (const token of ['flex', 'flex-wrap', 'gap-1.5', 'pointer-coarse:grid', 'pointer-coarse:grid-cols-4', 'pointer-coarse:gap-3'])
    assert.ok(tokens(group).includes(token), token);
  const swatches = classesOf(html, /<button [^>]*role="radio"[^>]*>/);
  assert.equal(swatches.length, 8);
  // 32 px swatches with 12 px between them: a 44 px pitch.
  for (const classes of swatches) assert.ok(tokens(classes).includes('size-5') && tokens(classes).includes('pointer-coarse:size-8'), classes);
});

test('a toast is held while the pointer is on it and while focus is in it, and not by focus moving inside it', () => {
  const calls: string[] = [];
  const handlers = holdWhileUsed({ hold: (id) => calls.push(`hold ${id}`), release: (id) => calls.push(`release ${id}`) }, 7);
  const inside = {};
  const toast = { contains: (node: unknown) => node === inside } as unknown as HTMLElement;
  const focus = (relatedTarget: unknown) => ({ currentTarget: toast, relatedTarget: relatedTarget as HTMLElement | null });

  handlers.onPointerEnter();
  handlers.onPointerLeave();
  handlers.onFocus(focus(null)); // tabbed in from the page
  handlers.onBlur(focus(inside)); // from its link to its Dismiss button
  handlers.onFocus(focus(inside));
  handlers.onBlur(focus({})); // out to the page
  assert.deepEqual(calls, ['hold 7', 'release 7', 'hold 7', 'release 7']);

  assert.match(source('./Toast.tsx'), /<div\s+\{\.\.\.holdWhileUsed\(toasts, toast\.id\)\}/);
});

// WCAG relative luminance and contrast, for the colours as index.css writes them (#rrggbb).
const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const luminance = (color: number[]) => 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** `color` at `alpha` over `under`, as the browser paints a `bg-danger/15`. */
const over = (color: number[], alpha: number, under: number[]) => color.map((c, i) => c * alpha + under[i] * (1 - alpha));

test('in the light theme success and danger meet WCAG AA where they carry meaning, and the dark theme is as it was', () => {
  const css = source('../index.css');
  const block = (selector: string) => css.match(new RegExp(`\\n${selector} \\{([^}]*)\\}`))?.[1] ?? '';
  const token = (body: string, name: string) => body.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1] ?? '';
  const light = block(':root');
  const [surface, canvas, success, danger] = ['surface', 'canvas', 'success', 'danger'].map((name) => rgb(token(light, name)));
  const pairs: [string, number[], number[]][] = [
    ['success text on surface', success, surface],
    ['success text on canvas', success, canvas],
    ['canvas text on success (the pressed Watched button)', canvas, success],
    ['danger text on surface', danger, surface],
    ['canvas text on danger (Delete)', canvas, danger],
    ['danger on its 15% tint over surface (the Removed badges)', danger, over(danger, 0.15, surface)],
    ['danger on its 15% tint over canvas (Triage)', danger, over(danger, 0.15, canvas)],
  ];
  for (const [name, fg, bg] of pairs) assert.ok(contrast(fg, bg) >= 4.5, `${name}: ${contrast(fg, bg).toFixed(2)}`);

  const dark = block('\\.dark');
  assert.equal(token(dark, 'success'), '#3ddc84');
  assert.equal(token(dark, 'danger'), '#ff6b6b');
  // The sidebar's section headings are plain muted (6.6:1 on surface), not muted at 80% (4.1:1).
  assert.match(source('./SidebarCollections.tsx'), /tracking-\[0\.08em\] text-muted">/);
});

test('a tap on anything to press is only a tap, so quick taps never zoom the page, and utilities can still override it', () => {
  const css = source('../index.css');
  const rule = css.match(/\n@layer base \{\s*a,\s*button,\s*label,\s*summary,\s*\[role='button'\] \{\s*touch-action: manipulation;\s*\}\s*\}/);
  assert.ok(rule, 'one base-layer rule for links, buttons, labels, summaries and role=button');
});
