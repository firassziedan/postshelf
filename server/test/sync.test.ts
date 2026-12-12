import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { savedFeedPath } from '../src/instagram/feed.ts';
import { PACING } from '../src/instagram/limits.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { listPosts } from '../src/library/query.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { igAnswer, igReel } from './support/igAnswers.ts';
import { seed } from './support/pacerHarness.ts';
import {
  addPost,
  CHECKPOINT,
  cursorOf,
  drive,
  GARBLED,
  harness,
  HOUR,
  lanes,
  NOW,
  passDone,
  postRow,
  setRow,
  STUCK,
  syncRow,
  wait,
} from './support/syncHarness.ts';
import type { Feed } from './support/syncHarness.ts';

// The saved-posts sync (createSync) over the real pacer and API adapter, with a scripted transport in place of IG
// Bridge, a fake clock and a local fake CDN (see support/syncHarness.ts). Nothing here reaches Instagram or its CDN.
//
// Fake time runs on while the fake CDN answers in real time, so a check of what happens *between* two pages uses
// pages without posts (no thumbnail to download): those run on fake time alone.

/** Everything the user (or an import) owns on a post: the sync must leave all of it as it was. */
function userData(db: Database, id: number) {
  const r = { ...(db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as Record<string, unknown>) };
  const labels = db.prepare('SELECT label_id FROM post_labels WHERE post_id = ? ORDER BY label_id').all(id);
  const folders = db.prepare('SELECT folder_id, added_at FROM folder_posts WHERE post_id = ? ORDER BY folder_id').all(id);
  return {
    columns: [r.watched_at, r.note, r.note_updated_at, r.saved_at, r.removed_at, r.source, r.kind, r.url, r.owner_username],
    labels: labels.map((l) => ({ ...l })),
    folders: folders.map((f) => ({ ...f })),
  };
}

test('nothing is asked while the sync is off, even with PostShelf Bridge connected', async (t) => {
  const s = await harness(t, { feed: { '': { codes: ['KnownA'], next: null, more: false } }, connected: false });
  s.connect();
  await wait(s.clock, 120);
  assert.deepEqual(s.jobs, []);
  const status = s.sync.status();
  assert.equal(status.enabled, false);
  assert.equal(status.state, 'idle');
  assert.equal(status.waitingFor, null);
  assert.equal(status.mode, null);
  assert.equal(syncRow(s.db).enabled, 0);
});

test('the sync enriches the posts the library has, adds the others, saves thumbnails and leaves user data alone', async (t) => {
  const known = ['KnownA', 'KnownB'];
  const s = await harness(t, {
    feed: { '': { codes: ['NewOne1', 'KnownA', 'NewTwo2', 'KnownB'], next: 'c1' }, c1: { codes: [], next: null, more: false } },
  });
  const ids = known.map((code) => addPost(s.db, code));
  s.db.prepare("UPDATE posts SET watched_at = 77, note = 'my note', note_updated_at = 78 WHERE id = ?").run(ids[0]);
  s.db.prepare('UPDATE posts SET removed_at = 99 WHERE id = ?').run(ids[1]);
  const label = Number(s.db.prepare("INSERT INTO labels (name, color, created_at) VALUES ('L', '#ef4444', 0)").run().lastInsertRowid);
  s.db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)').run(ids[0], label);
  const folder = Number(s.db.prepare("INSERT INTO folders (name, position, created_at) VALUES ('F', 0, 0)").run().lastInsertRowid);
  s.db.prepare('INSERT INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, 5)').run(folder, ids[1]);
  const before = ids.map((id) => userData(s.db, id));

  s.sync.start();
  assert.equal(syncRow(s.db).enabled, 1);
  await drive(s.clock, passDone(s.db));

  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1')]);
  assert.deepEqual(lanes(s.db), [{ lane: 'background', kind: 'saved_feed' }], 'every request went through the background lane');
  ids.forEach((id, i) => assert.deepEqual(userData(s.db, id), before[i], `user data of post ${known[i]}`));
  for (const code of known) {
    const r = postRow(s.db, code);
    assert.equal(r.ig_status, 'ok');
    assert.equal(r.ig_pk, shortcodeToPk(code));
    assert.equal(r.feed_cursor, '', 'seen on the first page');
    assert.equal(r.source, 'export');
  }

  const foundAt = Math.floor(NOW / 1000);
  for (const code of ['NewOne1', 'NewTwo2']) {
    const r = postRow(s.db, code);
    assert.equal(r.source, 'sync');
    assert.equal(r.url, `https://www.instagram.com/reel/${code}/`);
    assert.equal(r.kind, 'reel');
    assert.equal(r.caption, `Caption of ${code} #SyncTag`);
    assert.equal(r.owner_username, 'ig_owner');
    assert.equal(r.owner_name, 'IG Owner');
    assert.equal(r.owner_url, 'https://www.instagram.com/ig_owner/');
    assert.ok((r.saved_at as number) >= foundAt && (r.saved_at as number) <= foundAt + 60, 'saved when it was found');
    assert.equal(r.first_import_id, null);
    assert.equal(r.raw_export, null);
    assert.equal(r.ig_status, 'ok');
    assert.equal(r.feed_cursor, '');
  }
  const found = (q: string) => listPosts(s.db, { ...DEFAULT_QUERY, view: 'all', q }, 0, 50).items.map((c) => c.shortcode);
  assert.deepEqual(found('NewTwo2'), ['NewTwo2'], 'the caption is searchable');
  assert.deepEqual(found('#synctag').sort(), ['NewOne1', 'NewTwo2'], 'and its hashtags too');
  assert.deepEqual(
    listPosts(s.db, { ...DEFAULT_QUERY, view: 'all' }, 0, 50).items.slice(0, 2).map((c) => c.shortcode),
    ['NewOne1', 'NewTwo2'],
    'posts found together keep the feed order, newest saved first',
  );

  for (const code of ['NewOne1', 'KnownA', 'NewTwo2', 'KnownB']) {
    assert.equal(postRow(s.db, code).thumb_path, `${code}.jpg`);
    assert.deepEqual(readFileSync(join(s.config.thumbsDir, `${code}.jpg`)), JPEG_BYTES);
  }
  assert.equal(s.cdn.seen.length, 4);

  const row = syncRow(s.db);
  assert.equal(row.pages_done, 2);
  assert.equal(row.items_seen, 4);
  assert.equal(row.added, 2);
  assert.ok((row.last_page_at as number) >= NOW && (row.last_page_at as number) <= s.clock.now());
  assert.deepEqual(
    s.cards.map((c) => c.id).sort(),
    ['NewOne1', 'KnownA', 'NewTwo2', 'KnownB'].map((code) => postRow(s.db, code).id as number).sort(),
  );
  assert.equal(s.cards.find((c) => c.id === ids[0])?.thumbVersion, postRow(s.db, 'KnownA').enriched_at, 'with the new thumbnail');
  const first = s.published.find((p) => p.pagesDone === 1);
  assert.ok(first !== undefined, 'each page is published');
  assert.equal(first.state, 'running');
  assert.equal(first.added, 2);
});

test('the cursor is saved after every page, and a restart goes on from it', async (t) => {
  const feed: Feed = {
    '': { codes: [], next: 'c1' },
    c1: { codes: [], next: 'c2' },
    c2: { codes: [], next: 'c3' },
    c3: { codes: ['LastPage1'], next: null, more: false },
  };
  const first = await harness(t, { feed });
  first.sync.start();
  await drive(first.clock, () => syncRow(first.db).pages_done === 1);
  assert.equal(syncRow(first.db).cursor, 'c1');
  assert.equal(syncRow(first.db).mode, 'full');
  await drive(first.clock, () => syncRow(first.db).pages_done === 2);
  assert.equal(syncRow(first.db).cursor, 'c2');
  assert.deepEqual(first.jobs, [savedFeedPath(null), savedFeedPath('c1')]);
  first.close(); // the server stops

  const second = await harness(t, { feed, reuse: first, connected: false });
  await wait(second.clock, 60);
  assert.deepEqual(second.jobs, [], 'nothing is sent before PostShelf Bridge connects');
  assert.equal(second.sync.status().state, 'waiting');
  assert.equal(second.sync.status().waitingFor, 'bridge');
  second.connect();
  await drive(second.clock, () => second.jobs.length === 1);
  assert.deepEqual(second.jobs, [savedFeedPath('c2')], 'the first request carries the stored cursor');
  await drive(second.clock, passDone(second.db));
  assert.deepEqual(second.jobs, [savedFeedPath('c2'), savedFeedPath('c3')]);
  assert.equal(syncRow(second.db).pages_done, 4, 'the pass counts on where it was');
});

test('a full pass ends when more_available is false, and the runs after it are incremental', async (t) => {
  const s = await harness(t, {
    feed: { '': { codes: ['PassOne1'], next: 'c1' }, c1: { codes: ['PassTwo1'], next: null, more: false } },
  });
  s.sync.start();
  await drive(s.clock, passDone(s.db));
  const row = syncRow(s.db);
  assert.equal(row.full_pass_completed_at, row.last_run_finished_at);
  assert.ok((row.full_pass_completed_at as number) >= NOW);
  assert.equal(row.cursor, null);
  assert.equal(row.mode, 'incremental');
  assert.equal(row.pages_done, 2);
  assert.equal(row.error, null);
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, 2, 'nothing more until the next run is due');
  const status = s.sync.status();
  assert.equal(status.state, 'idle');
  assert.equal(status.enabled, true);
  assert.equal(status.mode, 'incremental');
  assert.equal(status.fullPassCompletedAt, row.full_pass_completed_at);
  assert.equal(s.published.at(-1)?.fullPassCompletedAt, row.full_pass_completed_at, 'the end was published');
});

test('an incremental run starts on connect once the last one is 6 h old, and stops after 2 pages with nothing new', async (t) => {
  const feed: Feed = {
    '': { codes: ['FreshSave', 'OldSaveA1'], next: 'c1' },
    c1: { codes: ['OldSaveB1'], next: 'c2' },
    c2: { codes: ['OldSaveC1'], next: 'c3' },
    c3: { codes: ['OldSaveD1'], next: 'c4' },
  };
  const done = { enabled: 1, mode: 'incremental', full_pass_completed_at: NOW - 48 * HOUR, last_run_finished_at: NOW - 2 * HOUR };
  const s = await harness(t, {
    feed,
    connected: false,
    row: { ...done, pages_done: 40, items_seen: 2000, added: 9 },
    before: (db) => ['OldSaveA1', 'OldSaveB1', 'OldSaveC1', 'OldSaveD1'].forEach((code) => addPost(db, code)),
  });

  s.connect(); // the last run ended 2 h ago: not due yet
  await wait(s.clock, 120);
  assert.deepEqual(s.jobs, []);
  assert.equal(s.sync.status().state, 'idle');
  s.disconnect();
  setRow(s.db, { last_run_finished_at: NOW - 7 * HOUR });
  s.connect();
  assert.equal(syncRow(s.db).last_run_finished_at, null, 'a run is under way');
  await drive(s.clock, () => syncRow(s.db).last_run_finished_at !== null);

  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c2')], 'page 1 added a post; 2 and 3 nothing');
  const row = syncRow(s.db);
  assert.equal(row.pages_done, 3, 'the counts are this run’s');
  assert.equal(row.items_seen, 4);
  assert.equal(row.added, 1);
  assert.equal(row.cursor, null);
  assert.equal(row.mode, 'incremental');
  assert.equal(row.full_pass_completed_at, NOW - 48 * HOUR);
  assert.equal(postRow(s.db, 'FreshSave').source, 'sync');
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, 3);

  s.sync.runNow(); // Sync now does not wait for 6 h
  await drive(s.clock, () => s.jobs.length === 5 && syncRow(s.db).last_run_finished_at !== null);
  assert.deepEqual(s.jobs.slice(3), [savedFeedPath(null), savedFeedPath('c1')], 'nothing new on either page');
});

const ATTEMPTS = 2 * (1 + PACING.transientRetries); // two failed attempts at a cursor, each with the pacer's retries
const repeat = (path: string, times: number) => Array<string>(times).fill(path);

test('two failed attempts at one cursor (HTTP 572) in a full pass start it over from the top, keeping that cursor until the top answers', async (t) => {
  const feed: Feed = {
    '': { codes: ['TopPost1'], next: 'c1' },
    c1: { codes: ['NextPost1'], next: 'c2' },
    c2: { codes: ['LastPost1'], next: null, more: false },
  };
  const running = { enabled: 1, mode: 'full', cursor: 'stuck', full_pass_completed_at: null, last_run_finished_at: null };
  let storedWhenTopAnswered: unknown = 'never';
  const s = await harness(t, {
    feed,
    row: running,
    answer: (path, _n, db) => {
      if (cursorOf(path) === 'stuck') return STUCK(path);
      if (cursorOf(path) === '' && storedWhenTopAnswered === 'never') storedWhenTopAnswered = syncRow(db).cursor;
      return undefined;
    },
    before: (db) => ['TopPost1', 'NextPost1', 'LastPost1'].forEach((code) => addPost(db, code)),
  });

  // A full pass started over stays full (P58): it reads on past pages with nothing new, to the end of the feed. (An
  // incremental run started over stays incremental: see sync.cursor.test.ts.)
  await drive(s.clock, () => syncRow(s.db).last_run_finished_at !== null);
  assert.deepEqual(s.jobs, [...repeat(savedFeedPath('stuck'), ATTEMPTS), savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c2')]);
  assert.equal(storedWhenTopAnswered, 'stuck', 'the stuck cursor stayed stored until the top page answered');
  assert.ok(s.published.every((p) => p.mode === 'full' || p.lastRunFinishedAt !== null), 'full until the pass ended');
  const row = syncRow(s.db);
  assert.ok((row.full_pass_completed_at as number) >= NOW, 'Instagram said the feed ended: the full pass is recorded');
  assert.equal(row.mode, 'incremental');
  assert.equal(row.cursor, null);
  assert.equal(row.error, null);
});

test('when the top page fails too after a stuck cursor, the sync keeps that cursor and stops until PostShelf Bridge reconnects', async (t) => {
  const running = { enabled: 1, mode: 'incremental', cursor: 'stuck', full_pass_completed_at: NOW - 48 * HOUR, last_run_finished_at: null };
  const s = await harness(t, { feed: {}, row: running, answer: (path) => (cursorOf(path) === 'stuck' ? STUCK(path) : GARBLED(path)) });
  await drive(s.clock, () => s.sync.status().error !== null);
  assert.deepEqual(s.jobs, [...repeat(savedFeedPath('stuck'), ATTEMPTS), savedFeedPath(null), savedFeedPath(null)]);
  const row = syncRow(s.db);
  assert.equal(row.cursor, 'stuck', 'an outage does not throw the position away');
  assert.equal(row.mode, 'incremental');
  assert.equal(row.full_pass_completed_at, NOW - 48 * HOUR);
  assert.equal(row.last_run_finished_at, null, 'the run is still under way');
  const status = s.sync.status();
  assert.equal(status.state, 'idle');
  assert.match(status.error ?? '', /first page/);
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, ATTEMPTS + 2);

  s.disconnect();
  s.connect(); // PostShelf Bridge reconnecting wakes it, from where it was
  await drive(s.clock, () => s.jobs.length === ATTEMPTS + 3);
  assert.equal(s.jobs.at(-1), savedFeedPath('stuck'));
});

test('a second stuck cursor in one run stops the sync without ending the pass; only Sync now or Start wakes it', async (t) => {
  const s = await harness(t, {
    feed: { '': { codes: ['TopPost1'], next: 'deep' } },
    answer: (path) => (cursorOf(path) === 'deep' ? STUCK(path) : undefined),
  });
  s.sync.start();
  await drive(s.clock, () => s.sync.status().error !== null);
  const deep = repeat(savedFeedPath('deep'), ATTEMPTS);
  assert.deepEqual(s.jobs, [savedFeedPath(null), ...deep, savedFeedPath(null), ...deep]);
  const row = syncRow(s.db);
  assert.equal(row.full_pass_completed_at, null, 'the pass is not recorded as done');
  assert.equal(row.last_run_finished_at, null);
  assert.equal(row.mode, 'full');
  assert.equal(row.cursor, 'deep', 'it keeps its place');
  const status = s.sync.status();
  assert.equal(status.state, 'idle');
  assert.equal(status.enabled, true);
  assert.match(status.error ?? '', /stopped answering/);

  s.disconnect();
  s.connect();
  s.pacer.pause();
  s.pacer.resume();
  await wait(s.clock, 900);
  assert.equal(s.jobs.length, 2 + 2 * ATTEMPTS, 'neither PostShelf Bridge reconnecting nor Resume wakes it');
  assert.equal(s.sync.status().state, 'idle');

  s.sync.runNow();
  const resumed = s.sync.status();
  assert.equal(resumed.state, 'running');
  assert.equal(resumed.mode, 'full');
  await drive(s.clock, () => s.jobs.length === 3 + 2 * ATTEMPTS);
  assert.equal(s.jobs.at(-1), savedFeedPath('deep'), 'Sync now goes on from its place, in full mode');
  assert.equal(syncRow(s.db).mode, 'full');
  assert.equal(syncRow(s.db).full_pass_completed_at, null);
});

test('a page without an items array is a failed attempt, never the end of the pass', async (t) => {
  let garbled = 0;
  const s = await harness(t, {
    feed: { '': { codes: ['TopPost1'], next: 'c1' }, c1: { codes: [], next: null, more: false } },
    answer: (path) => (cursorOf(path) === 'c1' && garbled++ < 2 ? GARBLED(path) : undefined),
  });
  s.sync.start();
  await drive(s.clock, () => s.jobs.length === 4);
  // Two garbled pages at c1 started the pass over from the top instead of ending it.
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c1'), savedFeedPath(null)]);
  assert.equal(syncRow(s.db).full_pass_completed_at, null, 'two garbled pages did not end the pass');
  await drive(s.clock, passDone(s.db));
  assert.equal(s.jobs.length, 5, 'a real last page did');
});

test('a page with items but no boolean more_available is a failed attempt too (P47)', async (t) => {
  let odd = 0;
  const flagless = (path: string, flag: Record<string, unknown>) =>
    igAnswer(path, 200, { items: [{ media: igReel('OddPost1', 'http://127.0.0.1:9', NOW) }], next_max_id: 'c9', status: 'ok', ...flag });
  const s = await harness(t, {
    feed: { '': { codes: [], next: 'c1' }, c1: { codes: [], next: null, more: false } },
    answer: (path) => {
      if (cursorOf(path) !== 'c1' || odd >= 2) return undefined;
      return flagless(path, odd++ === 0 ? {} : { more_available: 'false' });
    },
  });
  s.sync.start();
  await drive(s.clock, passDone(s.db));
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c1'), savedFeedPath(null), savedFeedPath('c1')]);
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM posts WHERE shortcode = 'OddPost1'").get() as { n: number }).n, 0, 'nothing was written');
});

test('when the first page itself fails twice, the sync stops and says so until asked again', async (t) => {
  const s = await harness(t, { feed: {}, answer: GARBLED });
  s.sync.start();
  await drive(s.clock, () => s.sync.status().error !== null);
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath(null)]);
  await wait(s.clock, 900);
  assert.equal(s.jobs.length, 2, 'it does not ask again by itself');
  const status = s.sync.status();
  assert.equal(status.state, 'idle');
  assert.equal(status.enabled, true);
  assert.match(status.error ?? '', /first page/);
  assert.equal(status.fullPassCompletedAt, null);
  assert.equal(s.published.at(-1)?.error, status.error);

  s.sync.runNow();
  await drive(s.clock, () => s.jobs.length === 3);
  assert.equal(s.sync.status().state, 'running');
});

test('a page that points back to itself or to a page already read is a failed attempt, never the end of the feed', async (t) => {
  const self = await harness(t, { feed: { '': { codes: [], next: 'c1' }, c1: { codes: [], next: 'c1' } } });
  self.sync.start();
  await drive(self.clock, () => self.sync.status().error !== null);
  const twice = (cursor: string) => [savedFeedPath(cursor), savedFeedPath(cursor)];
  assert.deepEqual(self.jobs, [savedFeedPath(null), ...twice('c1'), savedFeedPath(null), ...twice('c1')]);
  await wait(self.clock, 300);
  assert.equal(self.jobs.length, 6, 'it stopped instead of looping');
  const row = syncRow(self.db);
  assert.equal(row.full_pass_completed_at, null);
  assert.equal(row.mode, 'full');
  assert.equal(row.cursor, 'c1');
  assert.match(self.sync.status().error ?? '', /stopped answering/);

  const back = await harness(t, {
    feed: { '': { codes: [], next: 'c1' }, c1: { codes: [], next: 'c2' }, c2: { codes: [], next: 'c1' } },
  });
  back.sync.start();
  await drive(back.clock, () => back.sync.status().error !== null);
  const walk = [savedFeedPath(null), savedFeedPath('c1'), ...twice('c2')];
  assert.deepEqual(back.jobs, [...walk, ...walk]);
  assert.equal(syncRow(back.db).full_pass_completed_at, null);
  assert.equal(syncRow(back.db).cursor, 'c2');
});

test('a hard stop mid-run sends nothing more until Resume, then it goes on from the cursor', async (t) => {
  let stopped = false;
  const s = await harness(t, {
    feed: { '': { codes: ['FirstPage'], next: 'c1' }, c1: { codes: ['SecondPg1'], next: null, more: false } },
    answer: (path) => {
      if (cursorOf(path) !== 'c1' || stopped) return undefined;
      stopped = true;
      return CHECKPOINT(path);
    },
  });
  s.sync.start();
  await drive(s.clock, () => s.pacer.status().pause !== null);
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1')]);
  await wait(s.clock, 1800);
  assert.equal(s.jobs.length, 2, 'no further request while paused');
  const paused = s.sync.status();
  assert.equal(paused.state, 'waiting');
  assert.equal(paused.waitingFor, 'paused');
  assert.equal(syncRow(s.db).cursor, 'c1');
  assert.equal(s.published.at(-1)?.waitingFor, 'paused', 'the change was published');

  s.pacer.resume();
  await drive(s.clock, passDone(s.db));
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1'), savedFeedPath('c1')]);
  assert.equal(postRow(s.db, 'SecondPg1').source, 'sync');
});

test('while the background budget is used up the sync waits on it, and says so', async (t) => {
  const s = await harness(t, {
    feed: { '': { codes: [], next: null, more: false } },
    before: (db) => seed(db, PACING.background.perHour, (i) => NOW - HOUR + 60_000 + i),
  });
  s.sync.start();
  await wait(s.clock, 30);
  assert.deepEqual(s.jobs, []);
  const status = s.sync.status();
  assert.equal(status.state, 'waiting');
  assert.equal(status.waitingFor, 'budget');
  await drive(s.clock, passDone(s.db), 120);
  assert.equal(s.jobs.length, 1, 'it goes on once the hour has room again');
});

test('Stop holds the sync before its next request is sent, and Start goes on from the cursor', async (t) => {
  const s = await harness(t, { feed: { '': { codes: [], next: 'c1' }, c1: { codes: [], next: 'c2' } } });
  s.sync.start();
  await drive(s.clock, () => syncRow(s.db).pages_done === 1);
  s.sync.stop();
  assert.equal(syncRow(s.db).enabled, 0);
  assert.equal(s.sync.status().state, 'idle');
  assert.equal(s.published.at(-1)?.enabled, false);
  await wait(s.clock, 600);
  assert.deepEqual(s.jobs, [savedFeedPath(null)]);
  assert.equal(s.pacer.status().background.queued, 0, 'the waiting request was given up');

  s.sync.start();
  await drive(s.clock, () => syncRow(s.db).pages_done === 2);
  assert.deepEqual(s.jobs, [savedFeedPath(null), savedFeedPath('c1')]);
});

test('closing stops the sync at once: nothing more is asked or written, and no timer is left', async (t) => {
  let release = () => {};
  const s = await harness(t, {
    feed: { '': { codes: ['FirstPage'], next: 'c1' }, c1: { codes: [], next: 'c2' } },
    cdnAnswer: (_url, res) => {
      release = () => res.destroy();
      return true; // the thumbnail download hangs until the test lets go
    },
  });
  s.sync.start();
  await drive(s.clock, () => s.cdn.seen.length === 1);
  s.close();
  release();
  await wait(s.clock, 600);
  assert.equal(s.jobs.length, 1);
  assert.equal(syncRow(s.db).pages_done, 0, 'the page was not counted');
  assert.equal(syncRow(s.db).cursor, null);
  assert.equal(postRow(s.db, 'FirstPage').thumb_path, null);
  assert.equal(existsSync(join(s.config.thumbsDir, 'FirstPage.jpg')), false);
  assert.equal(s.clock.pending(), 0);
});
