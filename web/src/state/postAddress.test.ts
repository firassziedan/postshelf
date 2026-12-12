import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import type { PostDetail } from '../../../shared/types.ts';
import { postOptions } from '../api/hooks.ts';
import { card, detailOf, resetHarness } from '../api/testHarness.ts';
import { moveToIdAddress, popupPostOptions, usePopupPost } from './postAddress.ts';
import type { AddressMover } from './postAddress.ts';

// How the post popup reads its address and moves an old one to the post's library id (A19). The popup itself renders
// into a portal, which react-dom/server cannot render, so it reads through usePopupPost, rendered here on its own, and
// its effect hands everything it decides to moveToIdAddress: tested with a real QueryClient and a `navigate` that
// records what it is asked. The effect itself needs a DOM, which react-dom/server never runs: the browser checks it.

const clients: QueryClient[] = [];
afterEach(() => {
  resetHarness();
  for (const qc of clients.splice(0)) qc.clear();
});

const newClient = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(qc);
  return qc;
};

const post: PostDetail = detailOf(card(42, { shortcode: 'DeqVE3EZnHH' }));
const search = '?view=all&q=pasta';

/** A popup's query client and a `navigate` that records each call, with what the popup would read for `/p/42` then. */
function mover() {
  const qc = newClient();
  const calls: { args: Parameters<AddressMover['navigate']>; atId: PostDetail | undefined }[] = [];
  const navigate: AddressMover['navigate'] = (...args) => {
    calls.push({ args, atId: qc.getQueryData(popupPostOptions('42').queryKey) });
  };
  return { qc, navigate, calls };
}

test('a post opened at its shortcode moves to /p/<id> in place, with the same search, and stays on screen', () => {
  const { qc, navigate, calls } = mover();
  moveToIdAddress({ postKey: 'DeqVE3EZnHH', loaded: post, search, closing: false }, { qc, navigate });
  assert.deepEqual(
    calls.map((call) => call.args),
    [[{ pathname: '/p/42', search }, { replace: true }]],
    'the history entry is replaced, not added to',
  );
  // The address the popup reads next is the string '42': the details are already there when it gets it.
  assert.equal(calls[0].atId, post);
});

test('nothing moves while the popup is closing, before the post has loaded, or once the address is its id', () => {
  const { qc, navigate, calls } = mover();
  moveToIdAddress({ postKey: 'DeqVE3EZnHH', loaded: post, search, closing: true }, { qc, navigate });
  moveToIdAddress({ postKey: 'DeqVE3EZnHH', loaded: undefined, search, closing: false }, { qc, navigate });
  moveToIdAddress({ postKey: '42', loaded: post, search, closing: false }, { qc, navigate });
  assert.deepEqual(calls, []);
  assert.equal(qc.getQueryData(popupPostOptions('42').queryKey), undefined, 'nothing is put in the cache either');
});

test('the popup asks the server for its route key as it stands: a shortcode and an id both open the post', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (path: string) => {
    requests.push(path);
    return Response.json(post);
  }) as typeof fetch;
  const qc = newClient();
  assert.equal((await qc.fetchQuery(popupPostOptions('DeqVE3EZnHH'))).id, 42);
  assert.equal((await qc.fetchQuery(popupPostOptions('42'))).id, 42);
  assert.deepEqual(requests, ['/api/posts/DeqVE3EZnHH', '/api/posts/42']);
});

/** What usePopupPost serves on its first render for the route key `postKey`, from what `qc` holds already. */
function served(qc: QueryClient, postKey: string): PostDetail | undefined {
  let data: PostDetail | undefined;
  function Probe() {
    data = usePopupPost(postKey, { current: false }).data;
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(Probe))));
  return data;
}

test('the popup serves the post its route key names, a shortcode from an old link as well as an id', () => {
  const qc = newClient();
  // Where each answer of the server is kept: GET /api/posts/<shortcode> under the code, GET /api/posts/<id> under the id.
  qc.setQueryData(postOptions('DeqVE3EZnHH').queryKey, post);
  qc.setQueryData(postOptions(42).queryKey, post);
  assert.equal(served(qc, 'DeqVE3EZnHH'), post, 'an old link: read as it stands, not as an id it is not');
  assert.equal(served(qc, '42'), post);
});
