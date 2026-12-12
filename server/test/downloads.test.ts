import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { getPairingCode } from '../src/bridge/pairing.ts';
import { downloadDirFor, itemFileName, postJson, resolveInMedia } from '../src/downloads/files.ts';
import { createDownloadQueue, queueDownloads } from '../src/downloads/queue.ts';
import { markUnavailable } from '../src/instagram/enrich.ts';
import { getPost } from '../src/library/posts.ts';
import { createTestDb, plentyOfSpace, seedLibrary, tempDir, until } from './helpers.ts';
import { downloadApp, enrich, GB, GIB, VIDEO_BYTES } from './support/downloadHarness.ts';
import { JPEG_BYTES } from './support/fakeCdn.ts';
import { connectFakeExtension } from './support/fakeExtension.ts';
import { igAnswer, igCarousel, igReel, igResponder, oeIn } from './support/igAnswers.ts';
import { lanes } from './support/liveBridge.ts';
import { HOUR } from './support/pacerHarness.ts';

// The download queue (spec §8.5): queueing, the files and post.json, two downloads at a time, a restart, the free-space
// guard, fresh links through the job's lane, and posts Instagram no longer shows. Through the whole app with a fake IG
// Bridge extension and a local fake CDN; nothing here reaches Instagram or its CDN.

const CODE = 'BNtzJUdjAAB';
const OTHER = 'BQfb1FMUQAC';
const THIRD = 'CZxBFLr1QAD';

const stateOf = (db: ReturnType<typeof createTestDb>, id: number): Record<string, unknown> => ({
  ...(db
    .prepare('SELECT download_state AS state, download_lane AS lane, download_requested_at AS at, download_error AS error FROM posts WHERE id = ?')
    .get(id) as object),
});

test('one post queues in the interactive lane, more in the background; queued, downloading and done posts are skipped, failed ones queued again', () => {
  const db = createTestDb();
  const { p1, p2, p3, p4, p5, p6 } = seedLibrary(db);
  assert.deepEqual(queueDownloads(db, { ids: [p1] }, 1000), { queued: 1, skipped: 0 });
  assert.deepEqual(stateOf(db, p1), { state: 'queued', lane: 'interactive', at: 1000, error: null });

  db.prepare("UPDATE posts SET download_state = 'downloading' WHERE id = ?").run(p2);
  db.prepare("UPDATE posts SET download_state = 'done' WHERE id = ?").run(p3);
  db.prepare("UPDATE posts SET download_state = 'failed', download_error = 'The CDN answered 500.' WHERE id = ?").run(p4);
  assert.deepEqual(queueDownloads(db, { ids: [p3] }, 1500), { queued: 0, skipped: 1 }, 'a done post is not downloaded again');
  assert.deepEqual(queueDownloads(db, { ids: [p1, p2, p3, p4, p5, 999] }, 2000), { queued: 2, skipped: 3 }, 'an unknown id counts as neither');
  assert.deepEqual(stateOf(db, p1), { state: 'queued', lane: 'interactive', at: 1000, error: null }, 'already queued: as it was');
  assert.equal(stateOf(db, p2).state, 'downloading');
  assert.equal(stateOf(db, p3).state, 'done');
  assert.deepEqual(stateOf(db, p4), { state: 'queued', lane: 'background', at: 2000, error: null }, 'failed: queued again, its error cleared');
  assert.deepEqual(stateOf(db, p5), { state: 'queued', lane: 'background', at: 2000, error: null });

  // A whole query is background work.
  const everything = { query: { ...DEFAULT_QUERY, view: 'all' as const }, excludeIds: [p5] };
  assert.deepEqual(queueDownloads(db, everything, 3000), { queued: 1, skipped: 4 });
  assert.deepEqual(stateOf(db, p6), { state: 'queued', lane: 'background', at: 3000, error: null });
  assert.deepEqual(queueDownloads(db, { ids: [] }, 4000), { queued: 0, skipped: 0 });
});

test('a download folder is <owner>/<shortcode>, the owner made of letters, digits, dots, dashes and underscores only', () => {
  assert.equal(downloadDirFor({ ownerUsername: 'chef_ali', shortcode: CODE }), `chef_ali/${CODE}`);
  assert.equal(downloadDirFor({ ownerUsername: 'a.b-c_9', shortcode: 'X' }), 'a.b-c_9/X');
  assert.equal(downloadDirFor({ ownerUsername: '../../etc', shortcode: 'X' }), '.._.._etc/X');
  assert.equal(downloadDirFor({ ownerUsername: 'chef ali/évier', shortcode: 'X' }), 'chef_ali__vier/X');
  for (const owner of [null, '', '.', '..']) assert.equal(downloadDirFor({ ownerUsername: owner, shortcode: 'X' }), '_unknown/X', String(owner));
  assert.equal(itemFileName(1, 'video'), '01.mp4');
  assert.equal(itemFileName(2, 'image'), '02.jpg');
  assert.equal(itemFileName(12, 'image'), '12.jpg');
});

test('resolveInMedia refuses every path that is not inside the media folder', () => {
  const media = tempDir();
  assert.equal(resolveInMedia(media, `chef_ali/${CODE}`), join(media, 'chef_ali', CODE));
  assert.equal(resolveInMedia(media, `chef_ali/${CODE}/01.mp4`), join(media, 'chef_ali', CODE, '01.mp4'));
  for (const bad of ['', '.', '..', '../x', 'a/../../x', 'a/..', '/etc/passwd', join(media, '..', 'x')])
    assert.throws(() => resolveInMedia(media, bad), /media folder/, JSON.stringify(bad));
});

test('post.json is the post as the library has it, with ISO dates and the files in order', () => {
  const db = createTestDb();
  const { p2 } = seedLibrary(db);
  const detail = getPost(db, p2);
  assert.ok(detail);
  const text = postJson({ ...detail, note: 'Try it' }, ['Recipes', 'Travel'], ['Watch later'], ['01.jpg', '02.mp4'], 1_761_480_000);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(JSON.parse(text), {
    shortcode: 'P2',
    url: 'https://www.instagram.com/p/P2/',
    kind: 'post',
    caption: 'وصفة الطَّبْخ السهلة',
    owner: { username: 'chef_ali', name: 'chef_ali' },
    savedAt: '1970-01-01T00:03:20.000Z',
    labels: ['Recipes', 'Travel'],
    folders: ['Watch later'],
    note: 'Try it',
    downloadedAt: '2025-10-26T12:00:00.000Z',
    files: ['01.jpg', '02.mp4'],
  });
});

test('a carousel downloads as 01.jpg, 02.mp4, 03.jpg and then post.json into <owner>/<code>/, and is done', async (t) => {
  const s = await downloadApp(t);
  const start = Math.floor(s.clock.now() / 1000);
  const id = s.addPost(CODE, { kind: 'post', savedAt: 1_650_000_000, caption: 'Export caption', ownerUsername: 'chef_ali', ownerName: 'Chef Ali' });
  enrich(s.db, igCarousel(CODE, s.cdn.origin, s.clock.now(), ['image', 'video', 'image']), s.clock.now());
  const addLabel = s.db.prepare('INSERT INTO labels (name, color, created_at) VALUES (?, ?, 0)');
  for (const name of ['Travel', 'Recipes'])
    s.db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)').run(id, Number(addLabel.run(name, '#ef4444').lastInsertRowid));
  const folder = Number(s.db.prepare("INSERT INTO folders (name, position, created_at) VALUES ('Watch later', 0, 0)").run().lastInsertRowid);
  s.db.prepare('INSERT INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, 0)').run(folder, id);
  s.db.prepare("UPDATE posts SET note = 'Try the second one' WHERE id = ?").run(id);

  assert.deepEqual(await s.enqueue(id), { queued: 1, skipped: 0 });
  await s.waitFor(() => s.state(id) === 'done', 'the download');
  const dir = `chef_ali/${CODE}`;
  assert.deepEqual(s.files(dir), ['01.jpg', '02.mp4', '03.jpg', 'post.json']);
  assert.deepEqual(readFileSync(join(s.mediaDir, dir, '01.jpg')), JPEG_BYTES);
  assert.deepEqual(readFileSync(join(s.mediaDir, dir, '02.mp4')), VIDEO_BYTES);
  const sidecar = readFileSync(join(s.mediaDir, dir, 'post.json'), 'utf8');
  const row = s.row(id);
  const doneAt = row.downloaded_at as number;
  assert.ok(doneAt >= start && doneAt <= s.clock.now() / 1000, 'downloaded now');
  // post.json is written just before the post is marked done, and the fake clock moves on while the files are
  // written, so its time may be a second or so earlier than the row's: a window, never one exact second.
  const { downloadedAt, ...described } = JSON.parse(sidecar);
  const writtenAt = Date.parse(downloadedAt) / 1000;
  assert.ok(Number.isInteger(writtenAt) && writtenAt >= start && writtenAt <= doneAt, `post.json written during the download (${downloadedAt})`);
  assert.deepEqual(described, {
    shortcode: CODE,
    url: `https://www.instagram.com/p/${CODE}/`,
    kind: 'post',
    caption: 'Export caption',
    owner: { username: 'chef_ali', name: 'Chef Ali' },
    savedAt: '2022-04-15T05:20:00.000Z',
    labels: ['Recipes', 'Travel'],
    folders: ['Watch later'],
    note: 'Try the second one',
    files: ['01.jpg', '02.mp4', '03.jpg'],
  });
  assert.equal(row.download_dir, dir);
  assert.equal(row.download_bytes, 2 * JPEG_BYTES.length + VIDEO_BYTES.length + Buffer.byteLength(sidecar));
  assert.equal(row.download_error, null);
  assert.deepEqual(s.fake.jobs, [], 'its links were fresh: Instagram was not asked');
  assert.deepEqual(s.cards.filter((c) => c.id === id).map((c) => c.downloadState), ['downloading', 'done']);
  const status = s.downloads.status();
  assert.deepEqual(
    { queued: status.queued, downloading: status.downloading, done: status.done, doneBytes: status.doneBytes, current: status.current },
    { queued: 0, downloading: 0, done: 1, doneBytes: row.download_bytes, current: [] },
  );
  assert.ok(s.statuses.some((st) => st.current.some((c) => c.postId === id && c.shortcode === CODE)), 'its progress was published');
});

test('at most two downloads run at once', async (t) => {
  let active = 0;
  let most = 0;
  const s = await downloadApp(t, () => ({}), {
    cdn: (url, res) => {
      if (!url.includes('.mp4')) return false;
      active += 1;
      most = Math.max(most, active);
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO_BYTES.length });
        res.end(VIDEO_BYTES, () => (active -= 1));
      }, 30);
      return true;
    },
  });
  const codes = ['ReelAAAA1', 'ReelAAAA2', 'ReelAAAA3', 'ReelAAAA4', 'ReelAAAA5'];
  const ids = codes.map((code) => s.addPost(code));
  for (const code of codes) enrich(s.db, igReel(code, s.cdn.origin, s.clock.now()), s.clock.now());
  assert.deepEqual(await s.enqueue(...ids), { queued: 5, skipped: 0 });
  await s.waitFor(() => ids.every((id) => s.state(id) === 'done'), 'every download');
  assert.equal(most, 2);
});

test('a restart mid-download: the post is queued again, no .partial is left, and it completes', async (t) => {
  let stall = true;
  const s = await downloadApp(t, () => ({}), {
    cdn: (url, res: ServerResponse) => {
      if (!stall || !url.includes('.mp4')) return false;
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO_BYTES.length });
      res.write(VIDEO_BYTES.subarray(0, 1000)); // and never the rest
      return true;
    },
  });
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  // A post that failed before, with a stray .partial in its folder (the process died during its cleanup).
  const failed = s.addPost(OTHER);
  s.db.prepare("UPDATE posts SET download_state = 'failed', download_error = 'x', download_dir = ? WHERE id = ?").run(`ig_owner/${OTHER}`, failed);
  mkdirSync(join(s.mediaDir, 'ig_owner', OTHER), { recursive: true });
  writeFileSync(join(s.mediaDir, 'ig_owner', OTHER, '01.mp4.partial'), 'half a video');
  writeFileSync(join(s.mediaDir, 'ig_owner', OTHER, 'notes.txt'), 'not the queue’s to delete');

  const dir = `ig_owner/${CODE}`;
  await s.enqueue(id);
  await s.waitFor(() => s.files(dir)?.includes('01.mp4.partial') === true, 'the video to start');
  await s.downloads.close();
  assert.equal(s.state(id), 'downloading', 'closing writes nothing: the next start finds it as it was');
  writeFileSync(join(s.mediaDir, dir, '01.mp4.partial'), 'left by a killed process');

  stall = false;
  const again = createDownloadQueue({ db: s.db, config: s.config, svc: s.instagram, clock: s.clock, statfs: plentyOfSpace });
  t.after(() => again.close());
  again.start();
  assert.equal(s.state(id), 'queued', 'downloading goes back to queued as it starts');
  await s.waitFor(() => s.state(id) === 'done', 'the download after the restart');
  assert.deepEqual(s.files(dir), ['01.mp4', 'post.json']);
  assert.deepEqual(readFileSync(join(s.mediaDir, dir, '01.mp4')), VIDEO_BYTES);
  assert.deepEqual(s.files(`ig_owner/${OTHER}`), ['notes.txt'], "the failed post's stray .partial is gone, and nothing else");
  assert.equal(s.state(failed), 'failed');
});

test('below the free-space guard nothing starts, the queue says why, and it looks again every minute', async (t) => {
  const s = await downloadApp(t, () => ({}), { free: 4 * GIB });
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await sleep(20); // the queue measures again before it would start, and plans its next look a minute from now
  const blocked = s.downloads.status();
  assert.deepEqual(
    { blocked: blocked.blocked, freeBytes: blocked.freeBytes, minFreeBytes: blocked.minFreeBytes, queued: blocked.queued },
    { blocked: 'disk_low', freeBytes: 4 * GIB, minFreeBytes: 5 * GB, queued: 1 },
  );
  await s.clock.advance(59_000);
  await sleep(20);
  assert.equal(s.state(id), 'queued');
  assert.equal(s.cdn.seen.length, 0, 'nothing was fetched');

  s.setFree(6 * GIB);
  await s.clock.advance(1000); // a minute after the first check
  await until(() => s.state(id) === 'done');
  assert.equal(s.downloads.status().blocked, null);
  assert.equal(s.downloads.status().freeBytes, 6 * GIB);

  // A free space that cannot be read is no free space.
  s.failStatfs(true);
  const next = s.addPost(OTHER);
  enrich(s.db, igReel(OTHER, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(next);
  assert.equal(s.downloads.status().blocked, 'disk_low');
  assert.equal(s.downloads.status().freeBytes, null);
  await sleep(20);
  assert.equal(s.state(next), 'queued');
});

test('space running out between two slides puts the download back in the queue with no folder, and it goes on once there is room', async (t) => {
  let fill = () => {};
  const s = await downloadApp(t, () => ({}), {
    cdn: (url) => {
      if (url.includes('/1.jpg')) fill(); // the disk fills up while the first slide downloads
      return false;
    },
  });
  fill = () => s.setFree(GIB);
  const id = s.addPost(CODE);
  enrich(s.db, igCarousel(CODE, s.cdn.origin, s.clock.now(), ['image', 'image']), s.clock.now());
  await s.enqueue(id);
  await until(() => s.downloads.status().blocked === 'disk_low' && s.state(id) === 'queued');
  assert.equal(s.files(`ig_owner/${CODE}`), null, 'what it had saved is removed');
  assert.equal(s.row(id).download_dir, null);

  fill = () => {};
  s.setFree(100 * GIB);
  await s.waitFor(() => s.state(id) === 'done', 'the download once there is room (the check a minute later)');
  assert.deepEqual(s.files(`ig_owner/${CODE}`), ['01.jpg', '02.jpg', 'post.json']);
});

test('expired links are refreshed once, in the lane of the job: interactive for one post, background for several', async (t) => {
  const codes = [CODE, OTHER, THIRD];
  const s = await downloadApp(t, (cdn, now) => ({ medias: codes.map((code) => igReel(code, cdn, now)) }));
  const [one, two, three] = codes.map((code) => s.addPost(code));
  const longAgo = s.clock.now() - 40 * HOUR; // the reels' video links last 30 h
  for (const code of codes) enrich(s.db, igReel(code, s.cdn.origin, longAgo), longAgo);

  await s.enqueue(one);
  await s.waitFor(() => s.state(one) === 'done', 'the single download');
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);
  await s.enqueue(two, three);
  await s.waitFor(() => s.state(two) === 'done' && s.state(three) === 'done', 'the bulk downloads');
  assert.deepEqual(lanes(s.db).slice(1), [
    { lane: 'background', kind: 'media_info' },
    { lane: 'background', kind: 'media_info' },
  ]);
  assert.equal(s.fake.jobs.length, 3, 'one request per post');
});

test('a link the CDN refuses is refreshed once and tried again; refused again, the download fails with no second refresh', async (t) => {
  let stale = '';
  let refuseAll = false;
  const s = await downloadApp(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now), igReel(OTHER, cdn, now)] }), {
    cdn: (url, res) => {
      if (!url.includes('.mp4') || !(refuseAll || url.includes(`oe=${stale}`))) return false;
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('URL signature expired');
      return true;
    },
  });
  const hourAgo = s.clock.now() - HOUR;
  stale = oeIn(30, hourAgo);
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, hourAgo), hourAgo); // 29 h left, but the CDN refuses it
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'done', 'the download with the new link');
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);

  refuseAll = true;
  const other = s.addPost(OTHER);
  enrich(s.db, igReel(OTHER, s.cdn.origin, hourAgo), hourAgo);
  await s.enqueue(other);
  await s.waitFor(() => s.state(other) === 'failed', 'the download to fail');
  assert.equal(s.row(other).download_error, "The CDN refused this post's links (403). Try again later.");
  assert.equal(lanes(s.db).length, 2, 'one refresh for it, never a loop');
  assert.equal(s.files(`ig_owner/${OTHER}`), null, 'its folder is removed');
  assert.equal(s.row(other).download_dir, null);
});

test('a post Instagram no longer shows fails at once without a request; one Instagram answers as gone fails the same', async (t) => {
  const s = await downloadApp(t, () => ({})); // Instagram knows no post: media info answers 404
  const known = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  markUnavailable(s.db, known); // it keeps its fresh links
  await s.enqueue(known);
  await s.waitFor(() => s.state(known) === 'failed');
  assert.equal(s.row(known).download_error, 'Not available on Instagram');
  assert.equal(s.fake.jobs.length, 0);
  assert.equal(s.cdn.seen.length, 0);

  const gone = s.addPost(OTHER); // never asked about
  await s.enqueue(gone);
  await s.waitFor(() => s.state(gone) === 'failed');
  assert.equal(s.row(gone).download_error, 'Not available on Instagram');
  assert.equal(s.fake.jobs.length, 1);
  assert.deepEqual(readdirSync(s.mediaDir), [], 'no post folder was made');
});

test("an owner named '../../etc' is a folder inside the media folder, and nothing is written outside it", async (t) => {
  const s = await downloadApp(t);
  const id = s.addPost(CODE, { ownerUsername: '../../etc' });
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'done');
  assert.equal(s.row(id).download_dir, `.._.._etc/${CODE}`);
  assert.deepEqual(s.files(`.._.._etc/${CODE}`), ['01.mp4', 'post.json']);
  assert.deepEqual(readdirSync(s.mediaDir), ['.._.._etc']);
  assert.equal(existsSync(resolve(s.mediaDir, '../../etc', CODE)), false);
});

test('while Instagram is paused a download that needs fresh links waits, saying so; fresh ones go on, and Resume lets it run', async (t) => {
  const s = await downloadApp(t, (cdn, now) => ({ medias: [igReel(CODE, cdn, now)] }));
  const waiting = s.addPost(CODE); // never asked about: it needs Instagram
  s.instagram.pacer.pause();
  await s.enqueue(waiting);
  await s.waitFor(() => s.downloads.status().blocked === 'paused', 'the queue to say it waits');
  assert.equal(s.state(waiting), 'queued');
  assert.equal(s.fake.jobs.length, 0);

  const fresh = s.addPost(OTHER);
  enrich(s.db, igReel(OTHER, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(fresh);
  await s.waitFor(() => s.state(fresh) === 'done', 'the post with fresh links');
  assert.equal(s.state(waiting), 'queued');

  s.instagram.pacer.noteActivity();
  s.instagram.pacer.resume();
  await s.waitFor(() => s.state(waiting) === 'done', 'the download after Resume');
  assert.equal(s.downloads.status().blocked, null);
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);
});

test('a hard stop while refreshing puts the download back in the queue, paused, with nothing retried', async (t) => {
  const s = await downloadApp(t, () => ({}), { respond: (path) => igAnswer(path, 400, { message: 'checkpoint_required', status: 'fail' }) });
  const id = s.addPost(CODE);
  await s.enqueue(id);
  await s.waitFor(() => s.downloads.status().blocked === 'paused', 'the hard stop');
  assert.equal(s.instagram.status().pacer.pause?.kind, 'hard_stop');
  assert.equal(s.state(id), 'queued');
  await s.clock.advance(10 * 60_000);
  await sleep(20);
  assert.equal(s.fake.jobs.length, 1, 'asked once, never again by itself');
});

test('without PostShelf Bridge a download that needs fresh links waits for it, and runs once it connects', async (t) => {
  const s = await downloadApp(t, () => ({}));
  await s.fake.close();
  await until(() => !s.instagram.status().bridge.connected);
  const id = s.addPost(CODE);
  await s.enqueue(id);
  await s.waitFor(() => s.downloads.status().blocked === 'not_connected');
  assert.equal(s.state(id), 'queued');

  const back = await connectFakeExtension({
    port: s.port,
    token: getPairingCode(s.db),
    respond: igResponder([igReel(CODE, s.cdn.origin, s.clock.now())]),
  });
  t.after(() => back.close());
  s.instagram.pacer.noteActivity();
  await s.waitFor(() => s.state(id) === 'done', 'the download once PostShelf Bridge is back');
  assert.equal(s.downloads.status().blocked, null);
});

test('a CDN that stops sending for the idle timeout fails the download, and leaves no folder', async (t) => {
  const s = await downloadApp(t, () => ({}), {
    idleMs: 150,
    cdn: (url, res) => {
      if (!url.includes('.mp4')) return false;
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO_BYTES.length });
      res.write(VIDEO_BYTES.subarray(0, 100));
      return true;
    },
  });
  const id = s.addPost(CODE);
  enrich(s.db, igReel(CODE, s.cdn.origin, s.clock.now()), s.clock.now());
  await s.enqueue(id);
  await s.waitFor(() => s.state(id) === 'failed', 'the idle timeout');
  assert.equal(s.row(id).download_error, 'The CDN stopped sending the file.');
  assert.equal(s.files(`ig_owner/${CODE}`), null);
  assert.equal(s.row(id).download_dir, null);
});
