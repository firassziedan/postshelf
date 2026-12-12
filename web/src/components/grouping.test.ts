import './testTsx.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { parseLibraryQuery, serializeLibraryQuery } from '../../../shared/query.ts';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import type { LibraryQuery, PostGroup } from '../../../shared/types.ts';
import { postIdsOptions, postsWindowOptions } from '../api/postsQueries.ts';
import { triageResumeOptions } from '../api/triage.ts';
import { createQueryClient } from '../queryClient.ts';
import { createToasts } from '../state/toasts.ts';

// Group by in the library page (G1, G3-G6), rendered with react-dom/server: the select and its URL, the ids request
// that sends the grouping and the browser's time zone, and the group headers.

const { DisplayOptions, filterCount } = await import('./FilterPanel.tsx');
const { GroupHeader, headerPlacement, withHeader } = await import('./GroupHeader.tsx');

const render = (node: ReactNode) =>
  renderToString(
    createElement(QueryClientProvider, { client: createQueryClient(createToasts()) }, createElement(MemoryRouter, null, node)),
  ).replaceAll('<!-- -->', '');

const nothing = () => {};
const controls = (query: LibraryQuery) => render(createElement(DisplayOptions, { query, setQuery: nothing }));

test('the Group by select offers every grouping in sentence case, next to the sort, showing the one in the URL', () => {
  const html = controls(DEFAULT_QUERY);
  const select = html.match(/<select aria-label="Group by"[^>]*>(.*?)<\/select>/s);
  assert.ok(select, 'a Group by select');
  const options = [...(select[1] ?? '').matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(options, [
    ['none', 'None'],
    ['saved_day', 'Saved: day'],
    ['saved_week', 'Saved: week'],
    ['saved_month', 'Saved: month'],
    ['saved_year', 'Saved: year'],
    ['posted_month', 'Posted: month'],
    ['posted_year', 'Posted: year'],
    ['account', 'Account'],
    ['type', 'Type'],
    ['watched', 'Watched'],
    ['status', 'Status'],
  ]);
  // Right after the sort, under its own heading, in the Sort & group popover on desktop and in the Filters sheet on a
  // phone (the same controls).
  assert.match(html, /aria-label="Sort".*?<\/select><\/div><div role="group" aria-labelledby="([^"]+)"[^>]*><div [^>]*><h3 id="\1"[^>]*>Group by<\/h3><\/div><select aria-label="Group by"/s);
  assert.match(controls({ ...DEFAULT_QUERY, group: 'account' }), /<option value="account" selected="">Account<\/option>/);

  // Each option is a URL that reads back as itself; none is no parameter at all.
  for (const [value] of options) {
    const query = parseLibraryQuery(new URLSearchParams(`group=${value}`));
    assert.equal(query.group, value);
    const search = serializeLibraryQuery(query).toString();
    assert.equal(search, value === 'none' ? '' : `group=${value}`);
    assert.equal(parseLibraryQuery(new URLSearchParams(search)).group, value);
  }
  // A grouping is not a filter: the Filters button does not count it.
  assert.equal(filterCount({ ...DEFAULT_QUERY, group: 'saved_day' }, true), 0);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers the ids and cards requests, and logs every path asked for. */
function fakeServer(groups?: PostGroup[]) {
  const log: string[] = [];
  globalThis.fetch = (async (path: string) => {
    log.push(path);
    const url = new URL(path, 'http://127.0.0.1:4317');
    if (url.pathname === '/api/posts/ids') return Response.json({ ids: [3, 1, 2], ...(groups && { groups }) });
    if (url.pathname === '/api/posts/cards') return Response.json({ items: [] });
    if (url.pathname === '/api/triage/position') return Response.json(null);
    throw new Error(`unexpected ${path}`);
  }) as typeof fetch;
  return log;
}

test('a grouped list asks for its ids with the grouping and the browser time zone, and its windows carry the groups', async () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const groups: PostGroup[] = [
    { key: '2026-10', label: 'October 2026', count: 2, start: 0 },
    { key: '2026-09', label: 'September 2026', count: 1, start: 2 },
  ];
  const log = fakeServer(groups);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const grouped: LibraryQuery = { ...DEFAULT_QUERY, group: 'saved_month' };
  const page = await qc.fetchQuery(postsWindowOptions(grouped, 0));
  assert.deepEqual(page.groups, groups);
  assert.equal(page.total, 3);
  assert.equal(log[0], `/api/posts/ids?group=saved_month&tz=${encodeURIComponent(zone)}`);
  // The snapshot's key is the query alone, as every other reader of it builds it.
  assert.deepEqual(postIdsOptions(grouped).queryKey, ['postIds', 'group=saved_month']);

  await qc.fetchQuery(triageResumeOptions(grouped));
  assert.equal(log.at(-1), `/api/triage/position?group=saved_month&tz=${encodeURIComponent(zone)}`);
});

test('an ungrouped list asks exactly as before, without a time zone, and its windows have no groups', async () => {
  const log = fakeServer();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = await qc.fetchQuery(postsWindowOptions(DEFAULT_QUERY, 0));
  assert.deepEqual(page, { total: 3, offset: 0, items: [] });
  assert.equal(log[0], '/api/posts/ids?');
  await qc.fetchQuery(triageResumeOptions({ ...DEFAULT_QUERY, view: 'all' }));
  assert.equal(log.at(-1), '/api/triage/position?view=all');
});

const header = (group: PostGroup, collapsed: boolean) =>
  render(createElement(GroupHeader, { group, collapsed, onToggle: nothing }));

test('a group header is an h2 holding a button that says whether its group is open, with the label and the count', () => {
  const open = header({ key: '2026-10', label: 'October 2026', count: 1204, start: 0 }, false);
  assert.match(open, /^<div role="listitem"/);
  const h2 = open.match(/<h2[^>]*>(.*)<\/h2>/s)?.[1] ?? '';
  const button = h2.match(/^<button type="button" aria-expanded="true"[^>]*>(.*)<\/button>$/s);
  assert.ok(button, 'the h2 holds the disclosure button');
  // Seen: "October 2026" and a "1,204" pill. Heard: "October 2026, 1,204 posts".
  const text = (button[1] ?? '').replace(/<[^>]+>/g, '');
  assert.equal(text, 'October 2026, 1,204 posts');
  assert.match(button[1] ?? '', /<span class="sr-only">, <\/span>/);
  assert.match(button[1] ?? '', /<span class="sr-only"> posts<\/span>/);

  const collapsed = header({ key: 'منى', label: '@منى', count: 1, start: 9 }, true);
  assert.match(collapsed, /aria-expanded="false"/);
  // An account name in Arabic keeps its own direction, and the count its place after it.
  assert.match(collapsed, /<bdi dir="auto"[^>]*>@منى<\/bdi>/);
  assert.match(collapsed, /<span class="sr-only"> post<\/span>/);
});

test('every header is sticky in the flow of the list, at its own place, and the one at the top is always rendered', () => {
  // Two headers at 12 px and 600 px (44 px tall): the second's margin starts where the first ends.
  assert.deepEqual(headerPlacement(12, 0, 0, 44), { position: 'sticky', top: 0, marginTop: 12, height: 44 });
  assert.deepEqual(headerPlacement(600, 56, 0, 44), { position: 'sticky', top: 0, marginTop: 544, height: 44 });
  // In the list they stick under its own header.
  assert.equal(headerPlacement(0, 0, 40, 44).top, 40);
  // The header of the group at the top joins the rows rendered, first, unless it is one of them already.
  assert.deepEqual(withHeader([7, 8, 9], 2), [2, 7, 8, 9]);
  assert.deepEqual(withHeader([2, 3], 2), [2, 3]);
  assert.deepEqual(withHeader([0, 1], -1), [0, 1]);
});
