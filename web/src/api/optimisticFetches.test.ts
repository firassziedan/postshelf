import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { QueryObserver } from '@tanstack/react-query';
import type { PostDetail } from '../../../shared/types.ts';
import { postOptions } from './hooks.ts';
import { card, detailOf, fakeServer, flush, resetHarness, setup } from './testHarness.ts';

// Which fetches an edit cancels (see optimistic.ts): the real hooks behind the fake server of testHarness.ts.

afterEach(resetHarness);

test('a watched edit does not cancel the prefetch of another post, and a fetch of the edited post is cancelled and made again', async () => {
  const server = fakeServer();
  const { qc, hooks, detail } = setup([card(1)]);
  // The popup of post 1 is open: its detail has an observer, and a fetch of it is on its way.
  const own = postOptions('sc1');
  const stop = new QueryObserver(qc, { ...own, staleTime: Infinity }).subscribe(() => {});
  void qc.refetchQueries({ queryKey: own.queryKey });
  // The next post's details are being prefetched, as usePostNeighbors does while post 1 is shown.
  const next = postOptions('NEXT');
  void qc.prefetchQuery({ ...next, staleTime: 30_000 });
  await flush();
  const ownFetch = server.waiting('GET', '/api/posts/sc1');
  const nextFetch = server.waiting('GET', '/api/posts/NEXT');
  const fetchStatus = (key: readonly unknown[]) => qc.getQueryState(key)?.fetchStatus;

  const edit = hooks.update.mutateAsync({ postId: 1, watched: true });
  await flush();
  assert.equal(ownFetch.settled, true, 'the fetch of the edited post was cancelled');
  assert.equal(nextFetch.settled, false, 'the prefetch of the other post was left running');
  assert.equal(fetchStatus(next.queryKey), 'fetching');
  assert.equal(detail('sc1')?.watched, true, 'shown at once');

  // The prefetch finishes after the edit and its data lands.
  nextFetch.respond(200, detailOf(card(2, { shortcode: 'NEXT' })));
  await flush();
  assert.equal(qc.getQueryData<PostDetail>(next.queryKey)?.shortcode, 'NEXT');
  assert.equal(fetchStatus(next.queryKey), 'idle');

  server.waiting('PATCH', '/api/posts/1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_000 }));
  await edit;
  await flush();
  // The edited post's own detail is fetched again, now that the server has the edit.
  server.waiting('GET', '/api/posts/sc1').respond(200, detailOf(card(1, { watched: true }), { watchedAt: 1_800_000_000 }));
  await flush();
  assert.equal(detail('sc1')?.watched, true);
  assert.deepEqual(server.log().filter((l) => l.startsWith('GET /api/posts/')), ['GET /api/posts/sc1', 'GET /api/posts/NEXT', 'GET /api/posts/sc1']);
  stop();
});

test('a detail fetch of the edited post is found by its id or its shortcode in the key, even before it has any data', async () => {
  const server = fakeServer();
  const { qc, hooks } = setup([card(1), card(2)]);
  // Neither has data yet, so only the key says whose they are: post 1 by id, post 1 by shortcode, and post 2.
  const byId = postOptions(1);
  const byCode = postOptions('sc1');
  const other = postOptions('sc2');
  qc.removeQueries({ queryKey: byCode.queryKey });
  qc.removeQueries({ queryKey: other.queryKey });
  const stops = [byId, byCode, other].map((o) => new QueryObserver(qc, o).subscribe(() => {}));
  await flush();
  const [idFetch, codeFetch, otherFetch] = [
    server.waiting('GET', '/api/posts/1'),
    server.waiting('GET', '/api/posts/sc1'),
    server.waiting('GET', '/api/posts/sc2'),
  ];

  void hooks.update.mutateAsync({ postId: 1, watched: true }).catch(() => {});
  await flush();
  assert.deepEqual([idFetch.settled, codeFetch.settled, otherFetch.settled], [true, true, false]);
  for (const stop of stops) stop();
});
