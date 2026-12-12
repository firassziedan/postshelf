import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { loadConfig } from '../src/config.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { CdnError } from '../src/instagram/cdn.ts';
import { applyMedia, markUnavailable } from '../src/instagram/enrich.ts';
import { IgHardStopError, IgUnavailableError } from '../src/instagram/errors.ts';
import { parseMedia } from '../src/instagram/media.ts';
import type { ParsedMedia } from '../src/instagram/media.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { saveThumbnail } from '../src/instagram/thumbs.ts';
import { NotFoundError } from '../src/library/errors.ts';
import { listPosts } from '../src/library/query.ts';
import { buildSearchText } from '../src/text/normalize.ts';
import { createTestDb, makeParsedPost, seedLibrary, tempDir, until } from './helpers.ts';
import { fakeCdn, JPEG_BYTES } from './support/fakeCdn.ts';
import { FAKE_USER_AGENT } from './support/fakeExtension.ts';
import { igAnswer, igReel } from './support/igAnswers.ts';
import { lanes, live, settle } from './support/liveBridge.ts';
import { assertRejected, track } from './support/pacerHarness.ts';

// Enrichment: Instagram's media objects written into the library (applyMedia), thumbnails saved from a local fake CDN
// (saveThumbnail), and the on-demand refresh through a fake PostShelf Bridge extension (refreshMedia). Nothing here reaches
// Instagram or its CDN.

const CDN = 'http://127.0.0.1:9';
const NOW_MS = Date.UTC(2026, 9, 26, 12);

const parse = (raw: Record<string, unknown>): ParsedMedia => parseMedia(raw) as ParsedMedia;
const row = (db: Database, id: number): Record<string, unknown> => ({
  ...(db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as Record<string, unknown>),
});
const postCount = (db: Database) => (db.prepare('SELECT count(*) AS n FROM posts').get() as { n: number }).n;
const addPost = (db: Database, shortcode: string, over: Parameters<typeof makeParsedPost>[0] = { shortcode }) =>
  insertParsedPost(db, makeParsedPost({ ...over, shortcode }), { importId: null, source: 'export' });

/** Everything the user (or an import) owns on a post: enrichment must leave all of it as it was. */
function userData(db: Database, id: number) {
  const r = row(db, id);
  const labels = db.prepare('SELECT label_id FROM post_labels WHERE post_id = ? ORDER BY label_id').all(id);
  const folders = db.prepare('SELECT folder_id, added_at FROM folder_posts WHERE post_id = ? ORDER BY folder_id').all(id);
  return {
    columns: [r.watched_at, r.note, r.note_updated_at, r.saved_at, r.removed_at, r.source, r.kind, r.url],
    labels: labels.map((l) => ({ ...l })),
    folders: folders.map((f) => ({ ...f })),
  };
}
const textColumns = (db: Database, id: number) => {
  const r = row(db, id);
  return [r.caption, r.owner_username, r.owner_name, r.owner_url, r.search_text];
};

test('applyMedia writes every enrichment column and leaves user data, owner and caption as they were', () => {
  const db = createTestDb();
  const ids = seedLibrary(db);
  db.prepare("UPDATE posts SET note = 'keep this note', note_updated_at = 50 WHERE id = ?").run(ids.p1);
  const posts = [ids.p1, ids.p2, ids.p3, ids.p4, ids.p5];
  const before = posts.map((id) => ({ user: userData(db, id), text: textColumns(db, id) }));

  const media = parse(igReel('P1', CDN, NOW_MS));
  assert.deepEqual(applyMedia(db, media, { now: 1234, feedCursor: 'cursor-3' }), { postId: ids.p1 });
  for (const code of ['P2', 'P3', 'P4', 'P5']) assert.ok(applyMedia(db, parse(igReel(code, CDN, NOW_MS)), { now: 1234 }));

  const r = row(db, ids.p1);
  assert.equal(r.ig_pk, shortcodeToPk('P1'));
  assert.equal(r.media_type, 2);
  assert.equal(r.product_type, 'clips');
  assert.equal(r.taken_at, 1_650_000_000);
  assert.equal(r.duration_s, 12.5);
  assert.equal(r.width, 1080);
  assert.equal(r.height, 1920);
  assert.equal(r.carousel_count, null);
  assert.equal(r.owner_is_private, 1);
  assert.equal(r.media_json, JSON.stringify(media.items));
  assert.equal(r.media_urls_expire_at, media.expiresAt);
  assert.equal(r.enriched_at, 1234);
  assert.equal(r.ig_status, 'ok');
  assert.equal(r.feed_cursor, 'cursor-3');
  assert.equal(r.thumb_path, null, 'the thumbnail is saveThumbnail’s');
  assert.equal(row(db, ids.p2).feed_cursor, null, 'no cursor given, none written');

  posts.forEach((id, i) => {
    assert.deepEqual(userData(db, id), before[i].user, `user data of post ${id}`);
    assert.deepEqual(textColumns(db, id), before[i].text, `owner, caption and search text of post ${id}`);
  });
});

test('applyMedia fills an empty owner or caption from Instagram and rebuilds the search text', () => {
  const db = createTestDb();
  const { p6 } = seedLibrary(db); // no owner, no caption
  const q1 = addPost(db, 'Q1', { shortcode: 'Q1', ownerUsername: 'export_owner', ownerName: 'Export Owner', hashtags: ['kept'] });
  db.prepare("UPDATE posts SET note = 'my own note' WHERE id = ?").run(q1);
  const userBefore = [userData(db, p6), userData(db, q1)];

  applyMedia(db, parse(igReel('P6', CDN, NOW_MS)), { now: 10 });
  applyMedia(db, parse(igReel('Q1', CDN, NOW_MS)), { now: 10 });

  const r6 = row(db, p6);
  assert.equal(r6.owner_username, 'ig_owner');
  assert.equal(r6.owner_name, 'IG Owner');
  assert.equal(r6.owner_url, 'https://www.instagram.com/ig_owner/');
  assert.equal(r6.caption, 'A caption from Instagram #fromig');
  assert.equal(
    r6.search_text,
    buildSearchText({ caption: 'A caption from Instagram #fromig', ownerUsername: 'ig_owner', ownerName: 'IG Owner', hashtags: [], note: '' }),
  );
  const r1 = row(db, q1);
  assert.equal(r1.owner_username, 'export_owner', "the export's owner stays");
  assert.equal(r1.owner_name, 'Export Owner');
  assert.equal(r1.caption, 'A caption from Instagram #fromig');
  assert.equal(
    r1.search_text,
    buildSearchText({
      caption: 'A caption from Instagram #fromig',
      ownerUsername: 'export_owner',
      ownerName: 'Export Owner',
      hashtags: ['kept'],
      note: 'my own note',
    }),
  );
  assert.deepEqual([userData(db, p6), userData(db, q1)], userBefore);

  // The search indexes follow the new text.
  const found = (q: string) => listPosts(db, { ...DEFAULT_QUERY, view: 'all', q }, 0, 50).items.map((c) => c.id);
  assert.deepEqual(found('ig_owner'), [p6]);
  assert.deepEqual(found('fromig').sort(), [p6, q1].sort());
});

test('applyMedia keeps a known privacy when Instagram does not say, and the cursor when none is given', () => {
  const db = createTestDb();
  const id = addPost(db, 'BNtzJUdjAAB');
  applyMedia(db, parse(igReel('BNtzJUdjAAB', CDN, NOW_MS, { isPrivate: false })), { now: 1, feedCursor: '' });
  applyMedia(db, parse(igReel('BNtzJUdjAAB', CDN, NOW_MS, { isPrivate: null })), { now: 2 });
  const r = row(db, id);
  assert.equal(r.owner_is_private, 0);
  assert.equal(r.feed_cursor, '');
  assert.equal(r.enriched_at, 2);
});

test('applyMedia answers null and adds nothing for a post the library does not have', () => {
  const db = createTestDb();
  seedLibrary(db);
  const before = postCount(db);
  assert.equal(applyMedia(db, parse(igReel('BUnknown123', CDN, NOW_MS))), null);
  assert.equal(postCount(db), before);
  assert.equal((db.prepare('SELECT count(*) AS n FROM posts WHERE enriched_at IS NOT NULL').get() as { n: number }).n, 0);
});

test('a long-code post in the library matches the short code Instagram answers with (and a long one too)', () => {
  const db = createTestDb();
  const short = 'CZxBFLr1QAD';
  const id = addPost(db, short, { shortcode: short, shortcodeRaw: `${short}${'x'.repeat(28)}` });
  assert.deepEqual(applyMedia(db, parse(igReel(short, CDN, NOW_MS)), { now: 5 }), { postId: id });
  assert.equal(row(db, id).ig_pk, shortcodeToPk(short));
  assert.deepEqual(applyMedia(db, parse(igReel(`${short}${'Y'.repeat(28)}`, CDN, NOW_MS)), { now: 6 }), { postId: id });
  assert.equal(row(db, id).ig_pk, shortcodeToPk(short));
});

test('markUnavailable says Instagram no longer shows the post', () => {
  const db = createTestDb();
  const id = addPost(db, 'BNtzJUdjAAB');
  const before = userData(db, id);
  markUnavailable(db, id, 77);
  const r = row(db, id);
  assert.equal(r.ig_status, 'unavailable');
  assert.equal(r.enriched_at, 77);
  assert.deepEqual(userData(db, id), before);
});

// ------------------------------------------------------------------------------------------------------------------
// Thumbnails
// ------------------------------------------------------------------------------------------------------------------

function thumbSetup(origin: string) {
  const db = createTestDb();
  const config = { ...loadConfig({ IGD_DATA_DIR: tempDir() }), testCdnOrigin: origin };
  return { db, config, deps: { db, config, userAgent: 'Mozilla/5.0 (Test UA)' } };
}

test('saveThumbnail downloads the thumbnail once, and again only once its file is gone', async (t) => {
  const cdn = await fakeCdn(t);
  const { db, config, deps } = thumbSetup(cdn.origin);
  const code = 'BNtzJUdjAAB';
  const id = addPost(db, code);
  const media = parse(igReel(code, cdn.origin, Date.now()));
  applyMedia(db, media, { now: 1000 });

  assert.equal(await saveThumbnail(deps, id, media), true);
  const file = join(config.thumbsDir, `${code}.jpg`);
  assert.deepEqual(readFileSync(file), JPEG_BYTES);
  const first = row(db, id);
  assert.equal(first.thumb_path, `${code}.jpg`);
  assert.ok((first.enriched_at as number) > 1000, 'enriched_at is bumped, so the thumbnail URL changes');
  assert.equal(cdn.seen.length, 1);
  assert.match(cdn.seen[0].url, new RegExp(`^/v/${code}/480\\.jpg\\?oe=`), 'the smallest poster at least 360 wide');
  assert.equal(cdn.seen[0].headers['user-agent'], 'Mozilla/5.0 (Test UA)');
  assert.equal(cdn.seen[0].headers.cookie, undefined);

  assert.equal(await saveThumbnail(deps, id, media), false);
  assert.equal(cdn.seen.length, 1, 'the second call asks the CDN nothing');

  rmSync(file);
  assert.equal(await saveThumbnail(deps, id, media), true);
  assert.equal(cdn.seen.length, 2);
  assert.ok((row(db, id).enriched_at as number) > (first.enriched_at as number), 'a new file gets a new version');
  assert.deepEqual(readdirSync(config.thumbsDir), [`${code}.jpg`]);

  assert.equal(await saveThumbnail(deps, addPost(db, 'BQfb1FMUQAC'), { ...media, code: 'BQfb1FMUQAC', thumbUrl: null }), false);
  assert.equal(cdn.seen.length, 2, 'no link, no request');
});

test('a thumbnail the CDN refuses, or one that stalls past its deadline, leaves no file behind', async (t) => {
  const cdn = await fakeCdn(t, (url, res) => {
    if (url.includes('/BROKENxxxxx/')) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('no');
      return true;
    }
    if (url.includes('/STALLEDxxxx/')) {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.write(Buffer.alloc(10)); // and never the rest
      return true;
    }
    return false;
  });
  const { db, config, deps } = thumbSetup(cdn.origin);
  const broken = addPost(db, 'BROKENxxxxx');
  const stalled = addPost(db, 'STALLEDxxxx');

  await assert.rejects(saveThumbnail(deps, broken, parse(igReel('BROKENxxxxx', cdn.origin, Date.now()))), (err) => {
    assert.ok(err instanceof CdnError);
    assert.equal(err.reason, 'status');
    return true;
  });
  const started = Date.now();
  await assert.rejects(saveThumbnail(deps, stalled, parse(igReel('STALLEDxxxx', cdn.origin, Date.now())), { timeoutMs: 100 }));
  assert.ok(Date.now() - started < 3000, 'the deadline ended the download');

  assert.deepEqual(existsSync(config.thumbsDir) ? readdirSync(config.thumbsDir) : [], [], 'no file and no .partial');
  assert.equal(row(db, broken).thumb_path, null);
  assert.equal(row(db, stalled).thumb_path, null);
});

// ------------------------------------------------------------------------------------------------------------------
// refreshMedia, through a fake PostShelf Bridge extension and the real pacer (on a fake clock)
// ------------------------------------------------------------------------------------------------------------------

test('refreshMedia asks for media info by the post id, enriches the post, saves its thumbnail and publishes its card', async (t) => {
  const code = 'BNtzJUdjAAB';
  const s = await live(t, (cdn) => ({ medias: [igReel(code, cdn, Date.now())] }));
  const id = s.add(code);
  await assert.rejects(s.instagram.refreshMedia(999, { lane: 'interactive' }), NotFoundError);

  // No feed cursor known yet, so even preferFeedPage asks for the post alone.
  assert.equal(await settle(s.clock, s.instagram.refreshMedia(id, { lane: 'interactive', preferFeedPage: true })), 'ok');
  assert.deepEqual(s.fake.jobs, [`/api/v1/media/${shortcodeToPk(code)}/info/`]);
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'media_info' }]);
  const r = row(s.db, id);
  assert.equal(r.ig_status, 'ok');
  assert.equal(r.owner_is_private, 1);
  assert.equal(r.thumb_path, `${code}.jpg`);
  assert.ok(existsSync(join(s.config.thumbsDir, `${code}.jpg`)));
  assert.equal(s.cdn.seen.length, 1);
  assert.equal(s.cdn.seen[0].headers['user-agent'], FAKE_USER_AGENT, "the CDN sees Chrome's user agent");
  assert.deepEqual(s.cards, [{ id, thumbVersion: r.enriched_at, igStatus: 'ok', isPrivate: true, mediaType: 2 }]);
});

test('refreshMedia marks a post Instagram does not show as unavailable, and publishes that', async (t) => {
  const s = await live(t, () => ({}));
  const id = s.add('BNtzJUdjAAB');
  assert.equal(await settle(s.clock, s.instagram.refreshMedia(id, { lane: 'interactive' })), 'unavailable');
  const r = row(s.db, id);
  assert.equal(r.ig_status, 'unavailable');
  assert.equal(r.enriched_at, Math.floor(s.clock.now() / 1000));
  assert.equal(r.thumb_path, null);
  assert.equal(s.cdn.seen.length, 0);
  assert.deepEqual(s.cards, [{ id, thumbVersion: null, igStatus: 'unavailable', isPrivate: null, mediaType: null }]);
});

test('concurrent refreshes of one post share one request', async (t) => {
  const code = 'BNtzJUdjAAB';
  const s = await live(t, (cdn) => ({ medias: [igReel(code, cdn, Date.now())] }));
  const id = s.add(code);
  const both = Promise.all([
    s.instagram.refreshMedia(id, { lane: 'interactive' }),
    s.instagram.refreshMedia(id, { lane: 'interactive', preferFeedPage: true }),
  ]);
  assert.deepEqual(await settle(s.clock, both), ['ok', 'ok']);
  assert.equal(s.fake.jobs.length, 1);
  assert.equal(s.cdn.seen.length, 1);
});

test('a caller that gives up leaves a shared refresh running for the others; the last one cancels it', async (t) => {
  const code = 'BNtzJUdjAAB';
  const s = await live(t, (cdn) => ({ medias: [igReel(code, cdn, Date.now())] }), { delayMs: 50 });
  const id = s.add(code);
  const quitter = new AbortController();
  const first = track(s.instagram.refreshMedia(id, { lane: 'interactive', signal: quitter.signal }));
  const second = s.instagram.refreshMedia(id, { lane: 'interactive' });
  await until(() => s.fake.jobs.length === 1);
  quitter.abort();
  assert.equal(await settle(s.clock, second), 'ok');
  assertRejected(first, IgUnavailableError, { reason: 'cancelled' });
  assert.equal(s.fake.jobs.length, 1);

  // The next request waits its gap; its only caller leaves meanwhile, so it is never sent.
  const other = s.add('BQfb1FMUQAC');
  const alone = new AbortController();
  const gone = s.instagram.refreshMedia(other, { lane: 'interactive', signal: alone.signal });
  alone.abort();
  await assert.rejects(gone, (err) => err instanceof IgUnavailableError && err.reason === 'cancelled');
  await s.clock.advance(10_000);
  await sleep(20);
  assert.equal(s.fake.jobs.length, 1);
  assert.equal(s.instagram.pacer.status().interactive.queued, 0);
  assert.equal(row(s.db, other).ig_status, 'unknown');
});

test('a caller that leaves once Instagram has answered still gets the thumbnail saved (the CDN costs no request)', async (t) => {
  const code = 'BNtzJUdjAAB';
  let send = () => {};
  const s = await live(t, (cdn) => ({ medias: [igReel(code, cdn, Date.now())] }), {
    cdn: (_url, res) => {
      send = () => {
        res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': JPEG_BYTES.length });
        res.end(JPEG_BYTES);
      };
      return true; // held until the test sends it
    },
  });
  const id = s.add(code);
  const leaving = new AbortController();
  const refresh = s.instagram.refreshMedia(id, { lane: 'interactive', signal: leaving.signal });
  await until(() => s.cdn.seen.length === 1); // Instagram answered, and the thumbnail download has started
  leaving.abort();
  await assert.rejects(refresh, (err) => err instanceof IgUnavailableError && err.reason === 'cancelled');
  send();

  await until(() => row(s.db, id).thumb_path !== null);
  const r = row(s.db, id);
  assert.equal(r.thumb_path, `${code}.jpg`);
  assert.equal(r.ig_status, 'ok');
  assert.deepEqual(readFileSync(join(s.config.thumbsDir, `${code}.jpg`)), JPEG_BYTES);
  await until(() => s.cards.length === 1);
  assert.equal(s.cards[0].thumbVersion, row(s.db, id).enriched_at, 'its tile hears about the thumbnail');
  assert.equal(s.fake.jobs.length, 1);
});

test('a caller that leaves while the fallback request waits keeps what the feed page answered, thumbnails included', async (t) => {
  const s = await live(t, (cdn) => ({ medias: [igReel('BNtzJUdjAAB', cdn, Date.now())], pages: { '': [igReel('BQfb1FMUQAC', cdn, Date.now())] } }));
  const target = s.add('BNtzJUdjAAB');
  const neighbour = s.add('BQfb1FMUQAC');
  s.db.prepare("UPDATE posts SET feed_cursor = ''").run();
  const leaving = new AbortController();
  const refresh = s.instagram.refreshMedia(target, { lane: 'interactive', preferFeedPage: true, signal: leaving.signal });
  await until(() => s.instagram.pacer.status().interactive.queued === 1); // the page answered; media info waits its gap
  leaving.abort();
  await assert.rejects(refresh, (err) => err instanceof IgUnavailableError && err.reason === 'cancelled');

  await until(() => row(s.db, neighbour).thumb_path !== null);
  await s.clock.advance(10_000);
  await sleep(20);
  assert.deepEqual(s.fake.jobs, ['/api/v1/feed/saved/posts/?count=50'], 'the media-info request was never sent');
  assert.equal(row(s.db, target).ig_status, 'unknown');
  assert.equal(row(s.db, neighbour).ig_status, 'ok');
  assert.deepEqual(s.cards.map((c) => c.id), [neighbour]);
});

test('preferFeedPage refreshes every post of the page the post was last seen on, with one request', async (t) => {
  const codes = ['BNtzJUdjAAB', 'BQfb1FMUQAC', 'Bxyz123ABCD'];
  const s = await live(t, (cdn) => ({ pages: { 'cursor-7': [...codes, 'BnotInLib12'].map((c) => igReel(c, cdn, Date.now())) } }));
  const ids = codes.map(s.add);
  s.db.prepare("UPDATE posts SET feed_cursor = 'cursor-7'").run();
  const before = postCount(s.db);

  assert.equal(await settle(s.clock, s.instagram.refreshMedia(ids[1], { lane: 'interactive', preferFeedPage: true })), 'ok');
  assert.deepEqual(s.fake.jobs, ['/api/v1/feed/saved/posts/?count=50&max_id=cursor-7']);
  assert.deepEqual(lanes(s.db), [{ lane: 'interactive', kind: 'saved_feed' }]);
  for (const id of ids) {
    const r = row(s.db, id);
    assert.equal(r.ig_status, 'ok', `post ${id}`);
    assert.equal(r.feed_cursor, 'cursor-7');
    assert.equal(r.thumb_path, `${r.shortcode}.jpg`);
  }
  assert.equal(postCount(s.db), before, 'a post the library does not have is not added');
  assert.deepEqual(s.cards.map((c) => c.id).sort(), [...ids].sort());
});

test('preferFeedPage falls back to media info when the post is no longer on its page', async (t) => {
  const s = await live(t, (cdn) => ({
    medias: [igReel('BNtzJUdjAAB', cdn, Date.now())],
    pages: { '': [igReel('BQfb1FMUQAC', cdn, Date.now())] },
  }));
  const target = s.add('BNtzJUdjAAB');
  const neighbour = s.add('BQfb1FMUQAC');
  s.db.prepare("UPDATE posts SET feed_cursor = ''").run(); // the first page

  assert.equal(await settle(s.clock, s.instagram.refreshMedia(target, { lane: 'interactive', preferFeedPage: true })), 'ok');
  assert.deepEqual(s.fake.jobs, ['/api/v1/feed/saved/posts/?count=50', `/api/v1/media/${shortcodeToPk('BNtzJUdjAAB')}/info/`]);
  assert.equal(row(s.db, target).ig_status, 'ok');
  assert.equal(row(s.db, target).feed_cursor, '', 'the cursor it was last seen at stays');
  assert.equal(row(s.db, neighbour).ig_status, 'ok', 'the page refreshed the posts it did hold');
  assert.deepEqual(s.cards.map((c) => c.id).sort(), [target, neighbour].sort());
});

test('refreshes of one post in different lanes do not share: playback never waits behind a background refresh (P44)', async (t) => {
  const code = 'BNtzJUdjAAB';
  const s = await live(t, (cdn, now) => ({ medias: [igReel(code, cdn, now)] }));
  const id = s.add(code);
  const both = Promise.all([
    s.instagram.refreshMedia(id, { lane: 'background' }),
    s.instagram.refreshMedia(id, { lane: 'interactive' }),
  ]);
  assert.deepEqual(await settle(s.clock, both), ['ok', 'ok']);
  assert.equal(s.fake.jobs.length, 2, 'one request per lane');
  assert.deepEqual(lanes(s.db).map((r) => r.lane).sort(), ['background', 'interactive']);
});

test('preferFeedPage asks for the post alone when its saved-feed page fails, a stale cursor say (P45)', async (t) => {
  const code = 'BNtzJUdjAAB';
  const s = await live(t, (cdn, now) => ({ medias: [igReel(code, cdn, now)] })); // no page answers: every cursor is 404
  const id = s.add(code);
  s.db.prepare("UPDATE posts SET feed_cursor = 'stale-cursor' WHERE id = ?").run(id);

  assert.equal(await settle(s.clock, s.instagram.refreshMedia(id, { lane: 'interactive', preferFeedPage: true })), 'ok');
  assert.deepEqual(s.fake.jobs, ['/api/v1/feed/saved/posts/?count=50&max_id=stale-cursor', `/api/v1/media/${shortcodeToPk(code)}/info/`]);
  assert.equal(row(s.db, id).ig_status, 'ok');
  assert.equal(row(s.db, id).feed_cursor, 'stale-cursor', 'the post keeps the cursor it had');
});

test('preferFeedPage asks nothing more when the page stopped Instagram: a hard stop is not a failed page (P45)', async (t) => {
  const s = await live(t, () => ({}), { respond: (path) => igAnswer(path, 400, { message: 'checkpoint_required', status: 'fail' }) });
  const id = s.add('BNtzJUdjAAB');
  s.db.prepare("UPDATE posts SET feed_cursor = '' WHERE id = ?").run(id);
  await assert.rejects(settle(s.clock, s.instagram.refreshMedia(id, { lane: 'interactive', preferFeedPage: true })), IgHardStopError);
  assert.equal(s.fake.jobs.length, 1);
  assert.equal(row(s.db, id).ig_status, 'unknown');
});
