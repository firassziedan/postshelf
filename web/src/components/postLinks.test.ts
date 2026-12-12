import './testTsx.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { card } from '../api/testFixtures.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';

// The links that open a post from the library, rendered with react-dom/server: a grid tile and a list row open the
// post at its library id, so following one records no Instagram post code in the history (A19). And what the popup
// says when a link, by id or by an old shortcode, names no saved post.

const { PostTile } = await import('./PostTile.tsx');
const { ListRow } = await import('./ListRow.tsx');
const { PostNotFoundText } = await import('./PostNotFound.tsx');

const post = card(42, {
  shortcode: 'DeqVE3EZnHH',
  url: 'https://www.instagram.com/p/DeqVE3EZnHH/',
  ownerUsername: 'chef_ali',
  captionPreview: 'pasta',
  savedAt: 1_700_000_000,
  thumbVersion: 1,
  igStatus: 'ok',
});

const render = (node: ReactNode) =>
  renderToString(
    createElement(
      QueryClientProvider,
      { client: createQueryClient(createToasts()) },
      createElement(MemoryRouter, null, node),
    ),
  );

/** Every link of the app's own in the HTML: what a click would put in the browser's history. */
const appLinks = (html: string) => [...html.matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map((match) => match[1]);

const search = '?view=all&q=pasta';
/** The one link to the post, by its id with the library search, as the HTML spells it. */
const byId = '/p/42?view=all&amp;q=pasta';
const nothing = () => {};

test('a grid tile links to its post at /p/<id> with the library search, and to nothing by its Instagram code', () => {
  const html = render(createElement(PostTile, { post, search, labels: new Map(), onToggleWatched: nothing }));
  assert.deepEqual(appLinks(html), [byId]);
});

test('a list row links to its post at /p/<id> with the library search, and to nothing by its Instagram code', () => {
  const html = render(
    createElement(ListRow, {
      post,
      top: 0,
      selected: false,
      search,
      labels: new Map(),
      folders: new Map(),
      onToggleSelected: nothing,
      onToggleWatched: nothing,
    }),
  );
  assert.deepEqual(appLinks(html), [byId]);
});

/** The not-found text for `postKey`, without the markers react-dom/server puts between adjacent text nodes. */
const notFound = (postKey: string) =>
  renderToString(createElement(PostNotFoundText, { postKey })).replaceAll('<!-- -->', '');

test('a link whose id matches no saved post says so, and one by a shortcode names the code it looked for', () => {
  assert.equal(notFound('999'), '<p>No saved post matches this link. The link may be mistyped or out of date.</p>');
  assert.equal(
    notFound('NOPEcode1'),
    '<p>No saved post has the code <bdi class="font-mono">NOPEcode1</bdi>. The link may be mistyped or out of date.</p>',
  );
});
