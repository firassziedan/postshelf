import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { mediaInfoPath, parseMediaInfo, parseSavedFeedPage, SAVED_FEED_COUNT, savedFeedPath } from '../src/instagram/feed.ts';
import { parseMedia, urlExpiresAt } from '../src/instagram/media.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { ValidationError } from '../src/library/errors.ts';

const fx = (name: string) => fileURLToPath(new URL(`./fixtures/ig/${name}`, import.meta.url));
const fixtureText = (name: string): string => readFileSync(fx(name), 'utf8');
// The fixtures are plain JSON; tests that reach into them as loose objects use `any` for brevity.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fixture = (name: string): any => JSON.parse(fixtureText(name));

const candidate = (width: number, name = `c${width}`, oe = '6720A000') => ({
  width,
  height: width * 2,
  url: `https://scontent.cdninstagram.com/v/${name}.jpg?oe=${oe}`,
});
/** The smallest media object parseMedia accepts: an image post with the given candidates. */
const photo = (candidates: unknown[], extra: Record<string, unknown> = {}) => ({
  code: 'ABC',
  media_type: 1,
  image_versions2: { candidates },
  ...extra,
});

test('urlExpiresAt reads oe as hex unix seconds', () => {
  assert.equal(urlExpiresAt('https://scontent-fra5-1.cdninstagram.com/v/t51/1_n.jpg?stp=dst-jpg&oe=6720A1B2&_nc_sid=x'), 0x6720a1b2);
  assert.equal(urlExpiresAt('https://x.cdninstagram.com/a.mp4?oe=6720a1b2'), 0x6720a1b2);
  assert.equal(urlExpiresAt('https://x.cdninstagram.com/a.mp4?oe=0'), null);
  for (const none of [
    'https://x.cdninstagram.com/a.jpg',
    'https://x.cdninstagram.com/a.jpg?oe=',
    'https://x.cdninstagram.com/a.jpg?oe=zz',
    'https://x.cdninstagram.com/a.jpg?oe=12 34',
    'https://x.cdninstagram.com/a.jpg?noe=6720A1B2',
    'not a url',
    '',
  ])
    assert.equal(urlExpiresAt(none), null, none);
});

test('parseMedia: the reel fixture', () => {
  const raw = fixture('media_info_reel.json').items[0];
  const media = parseMedia(raw)!;
  const thumb360 = raw.image_versions2.candidates.find((c: { width: number }) => c.width === 360).url;
  const image1080 = raw.image_versions2.candidates.find((c: { width: number }) => c.width === 1080).url;
  const video720 = raw.video_versions.find((v: { width: number }) => v.width === 720).url;
  assert.deepEqual(media, {
    code: 'DC5-PPwtHHH',
    mediaType: 2,
    productType: 'clips',
    kind: 'reel',
    takenAt: 1761350400,
    durationS: 23.4,
    width: 720,
    height: 1280,
    carouselCount: null,
    owner: { username: 'demo_creator', fullName: 'Demo Creator', isPrivate: true },
    caption: 'A short demo clip with a made-up caption.',
    // The smallest candidate that is at least 360 wide: not the 240, not the 480 or the 1080.
    thumbUrl: thumb360,
    items: [{ type: 'video', width: 720, height: 1280, imageUrl: image1080, videoUrl: video720, durationS: 23.4 }],
    // The 720p video's link is the one that lapses first.
    expiresAt: 0x6720a1b2,
  });
  assert.notEqual(media.thumbUrl, raw.image_versions2.candidates[0].url);
});

test('parseMedia: the carousel fixture', () => {
  const raw = fixture('media_info_carousel.json').items[0];
  const media = parseMedia(raw)!;
  assert.equal(media.mediaType, 8);
  assert.equal(media.kind, 'post');
  assert.equal(media.productType, 'carousel_container');
  assert.equal(media.carouselCount, 3);
  assert.equal(media.durationS, null);
  assert.equal(media.width, 1080);
  assert.equal(media.height, 1350);
  assert.deepEqual(media.owner, { username: 'demo_gallery', fullName: null, isPrivate: false });
  assert.deepEqual(
    media.items.map((i) => i.type),
    ['image', 'video', 'image'],
  );
  const [first, second, third] = media.items;
  const kids = raw.carousel_media;
  // Each image is its largest candidate, wherever it sits in the list.
  assert.equal(first.imageUrl, kids[0].image_versions2.candidates[0].url);
  assert.equal(third.imageUrl, kids[2].image_versions2.candidates[1].url);
  assert.deepEqual([first.width, first.height, first.videoUrl, first.durationS], [1080, 1350, null, null]);
  assert.deepEqual([third.width, third.height], [1080, 1080]);
  // The video is the largest rendition; its poster is its largest image.
  assert.equal(second.videoUrl, kids[1].video_versions[0].url);
  assert.equal(second.imageUrl, kids[1].image_versions2.candidates[0].url);
  assert.deepEqual([second.width, second.height, second.durationS], [1080, 1350, 7.5]);
  // Thumbnail: the first slide's smallest candidate that is at least 360 wide (640 here).
  assert.equal(media.thumbUrl, kids[0].image_versions2.candidates[1].url);
  // Earliest link among the thumbnail and every slide's image and video.
  assert.equal(media.expiresAt, 0x6720cfff);
});

test('parseMedia keeps no Instagram ids: the identity is the shortcode, because JSON.parse rounds pk', () => {
  const text = fixtureText('media_info_reel.json');
  const exactPk = /"pk": (\d{19}),/.exec(text)![1];
  const raw = JSON.parse(text);
  assert.notEqual(String(raw.items[0].pk), exactPk, 'the fixture pk must be past 2^53 so the point is visible');
  const media = parseMedia(raw.items[0])!;
  assert.equal(shortcodeToPk(media.code), exactPk);
  assert.deepEqual(Object.keys(media).filter((k) => /pk|id$/i.test(k)), []);
});

test('parseMedia returns null without a code or for an unsupported media_type', () => {
  assert.equal(parseMedia(photo([candidate(400)], { code: undefined })), null);
  assert.equal(parseMedia(photo([candidate(400)], { code: '' })), null);
  assert.equal(parseMedia(photo([candidate(400)], { code: 42 })), null);
  for (const media_type of [0, 3, 5, 7, 9, '1', '2', null, undefined])
    assert.equal(parseMedia(photo([candidate(400)], { media_type })), null, String(media_type));
  for (const junk of [null, undefined, 'x', 7, [], true]) assert.equal(parseMedia(junk), null);
  assert.ok(parseMedia(photo([candidate(400)], { media_type: 1 })));
  assert.ok(parseMedia(photo([candidate(400)], { media_type: 2 })));
});

test('parseMedia maps product_type to kind', () => {
  const kindOf = (product_type: unknown) => parseMedia(photo([candidate(400)], { product_type }))!;
  assert.equal(kindOf('clips').kind, 'reel');
  assert.equal(kindOf('igtv').kind, 'tv');
  assert.equal(kindOf('feed').kind, 'post');
  assert.equal(kindOf('carousel_container').kind, 'post');
  assert.equal(kindOf('constructor').kind, 'post');
  assert.equal(kindOf(undefined).kind, 'post');
  assert.equal(kindOf(undefined).productType, null);
  assert.equal(kindOf('igtv').productType, 'igtv');
});

test('parseMedia thumbUrl: smallest candidate at least 360 wide, else the largest', () => {
  const thumbOf = (candidates: unknown[]) => parseMedia(photo(candidates))!.thumbUrl;
  assert.equal(thumbOf([candidate(1080), candidate(360), candidate(240), candidate(480)]), candidate(360).url);
  assert.equal(thumbOf([candidate(359), candidate(360)]), candidate(360).url);
  assert.equal(thumbOf([candidate(240), candidate(100), candidate(320)]), candidate(320).url);
  assert.equal(thumbOf([candidate(200)]), candidate(200).url);
  assert.equal(thumbOf([]), null);
  // Candidates missing a url or a width are ignored.
  assert.equal(thumbOf([{ width: 400, height: 800 }, { url: 'https://x.cdninstagram.com/a.jpg' }, candidate(500)]), candidate(500).url);
});

test('parseMedia items: a post without image candidates has no items and no thumbnail', () => {
  const media = parseMedia({ code: 'ABC', media_type: 1 })!;
  assert.deepEqual(media.items, []);
  assert.equal(media.thumbUrl, null);
  assert.equal(media.expiresAt, null);
});

test('parseMedia: a video without renditions has no videoUrl; the biggest rendition wins by area', () => {
  const bare = parseMedia({ code: 'ABC', media_type: 2, video_duration: 5, image_versions2: { candidates: [candidate(500)] } })!;
  assert.equal(bare.items[0].type, 'video');
  assert.equal(bare.items[0].videoUrl, null);
  assert.equal(bare.items[0].durationS, 5);
  const v = (width: number, height: number, name: string) => ({ width, height, url: `https://x.cdninstagram.com/${name}.mp4?oe=6720A000` });
  const many = parseMedia({
    code: 'ABC',
    media_type: 2,
    image_versions2: { candidates: [candidate(500)] },
    video_versions: [v(480, 854, 'a'), v(1080, 1920, 'b'), v(720, 1280, 'c'), v(1920, 1080, 'd')],
  })!;
  // 1080x1920 and 1920x1080 tie on area; the first of the two wins.
  assert.equal(many.items[0].videoUrl, 'https://x.cdninstagram.com/b.mp4?oe=6720A000');
  assert.deepEqual([many.items[0].width, many.items[0].height], [1080, 1920]);
});

test('parseMedia: owner, caption and numbers fall back to null', () => {
  const bare = parseMedia(photo([candidate(400)]))!;
  assert.deepEqual([bare.owner, bare.caption, bare.takenAt, bare.durationS, bare.width, bare.height, bare.carouselCount], [null, null, null, null, null, null, null]);
  const owner = (user: unknown) => parseMedia(photo([candidate(400)], { user }))!.owner;
  assert.deepEqual(owner({ username: 'a' }), { username: 'a', fullName: null, isPrivate: null });
  assert.deepEqual(owner({ username: 'a', full_name: 'A B', is_private: false }), { username: 'a', fullName: 'A B', isPrivate: false });
  assert.deepEqual(owner({ username: 'a', full_name: '', is_private: 1 }), { username: 'a', fullName: null, isPrivate: null });
  assert.equal(owner({ full_name: 'No Name' }), null);
  assert.equal(owner({ username: '' }), null);
  assert.equal(owner(null), null);
  const caption = (value: unknown) => parseMedia(photo([candidate(400)], { caption: value }))!.caption;
  assert.equal(caption({ text: 'hello' }), 'hello');
  assert.equal(caption({ text: '' }), null);
  assert.equal(caption({}), null);
  assert.equal(caption(null), null);
  assert.equal(caption('hello'), null);
  assert.equal(parseMedia(photo([candidate(400)], { taken_at: 'soon' }))!.takenAt, null);
});

test('parseMedia carousel counts: the explicit count, else the slides present, else null', () => {
  const slide = (n: number) => ({ media_type: 1, image_versions2: { candidates: [candidate(400, `s${n}`)] } });
  const carousel = (extra: Record<string, unknown>) => parseMedia({ code: 'ABC', media_type: 8, ...extra })!;
  assert.equal(carousel({ carousel_media_count: 5, carousel_media: [slide(1), slide(2)] }).carouselCount, 5);
  assert.equal(carousel({ carousel_media: [slide(1), slide(2)] }).carouselCount, 2);
  assert.equal(carousel({}).carouselCount, null);
  assert.deepEqual(carousel({}).items, []);
  // A slide that is neither an image nor a video, or has no image, is dropped; the rest stay in order.
  const odd = carousel({ carousel_media_count: 3, carousel_media: [slide(1), { media_type: 9 }, null, slide(3)] });
  assert.deepEqual(odd.items.map((i) => i.imageUrl), [candidate(400, 's1').url, candidate(400, 's3').url]);
  assert.equal(odd.carouselCount, 3);
  // A single post never reports a carousel count.
  assert.equal(parseMedia(photo([candidate(400)], { carousel_media_count: 4 }))!.carouselCount, null);
});

test('parseMedia expiresAt ignores URLs without oe and is null when none has it', () => {
  const plain = (n: number) => ({ width: n, height: n, url: `https://x.cdninstagram.com/p${n}.jpg` });
  assert.equal(parseMedia(photo([plain(400), plain(800)]))!.expiresAt, null);
  const mixed = parseMedia(photo([candidate(400, 'a', '6720B000'), candidate(800, 'b', '6720C000')]))!;
  // Only the thumbnail (400 wide) and the item image (800 wide) count, and the earlier of the two wins.
  assert.equal(mixed.expiresAt, 0x6720b000);
  const half = parseMedia(photo([plain(400), candidate(800, 'b', '6720C000')]))!;
  assert.equal(half.expiresAt, 0x6720c000);
});

test('savedFeedPath and mediaInfoPath build the two allow-listed paths', () => {
  assert.equal(SAVED_FEED_COUNT, 50);
  assert.equal(savedFeedPath(null), '/api/v1/feed/saved/posts/?count=50');
  assert.equal(savedFeedPath(''), '/api/v1/feed/saved/posts/?count=50');
  assert.equal(savedFeedPath('QVFE+abc=='), '/api/v1/feed/saved/posts/?count=50&max_id=QVFE%2Babc%3D%3D');
  assert.equal(savedFeedPath('a b&c'), '/api/v1/feed/saved/posts/?count=50&max_id=a%20b%26c');
  assert.equal(mediaInfoPath('3511111111111111111'), '/api/v1/media/3511111111111111111/info/');
  for (const bad of ['', 'abc', '12/34', '12?x=1', '../x', '-5', '1.5']) assert.throws(() => mediaInfoPath(bad), ValidationError, bad);
});

test('parseSavedFeedPage: two good items and one broken one', () => {
  const page = parseSavedFeedPage(fixture('saved_feed_page.json'));
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.moreAvailable, true);
  assert.equal(page.nextMaxId, 'QVFDdW1teV9jdXJzb3JfcGFnZV8y');
  assert.deepEqual(
    page.items.map((i) => [i.media.code, i.media.kind, i.media.mediaType]),
    [
      ['DC5-PPwtHHH', 'reel', 2],
      ['DEI6_I-YVVX', 'post', 1],
    ],
  );
  const photoItem = page.items[1].media;
  assert.equal(photoItem.caption, null);
  assert.deepEqual(photoItem.items.map((i) => [i.type, i.videoUrl, i.durationS]), [['image', null, null]]);
  // Until the live spike names the field, no item carries a saved-at time.
  assert.deepEqual(page.items.map((i) => i.savedAt), [null, null]);
});

test('parseSavedFeedPage: savedAt is the first numeric match among the configured keys', () => {
  const media = (code: string) => ({ code, media_type: 1, image_versions2: { candidates: [candidate(400)] } });
  const data = {
    items: [
      { media: media('AAA'), saved_at: 1761000000, other_time: 5 },
      { media: media('BBB'), saved_at: '1761000001', other_time: 1761000002 },
      { media: media('CCC') },
    ],
  };
  const at = (keys: readonly string[]) => parseSavedFeedPage(data, keys).items.map((i) => i.savedAt);
  assert.deepEqual(at(['saved_at']), [1761000000, null, null]);
  assert.deepEqual(at(['missing', 'other_time', 'saved_at']), [5, 1761000002, null]);
  assert.deepEqual(at([]), [null, null, null]);
  assert.deepEqual(parseSavedFeedPage(data).items.map((i) => i.savedAt), [null, null, null]);
});

test('parseSavedFeedPage: malformed pages are empty, and unusable entries are counted as skipped', () => {
  const empty = { items: [], moreAvailable: false, nextMaxId: null, skipped: 0 };
  for (const data of [null, undefined, 'x', 7, [], {}, { items: 'nope' }, { items: {} }])
    assert.deepEqual(parseSavedFeedPage(data), empty, JSON.stringify(data));
  const good = { media: { code: 'AAA', media_type: 1, image_versions2: { candidates: [candidate(400)] } } };
  const page = parseSavedFeedPage({
    items: [good, null, 5, 'x', {}, { media: null }, { media: { media_type: 1 } }, { media: { code: 'B', media_type: 4 } }],
    more_available: false,
  });
  assert.equal(page.items.length, 1);
  assert.equal(page.skipped, 7);
  assert.equal(page.moreAvailable, false);
});

test('parseSavedFeedPage: only a real true counts, and a cursor is a non-empty string or a number, as text (P57)', () => {
  const page = (extra: Record<string, unknown>) => parseSavedFeedPage({ items: [], ...extra });
  assert.deepEqual([page({ more_available: true, next_max_id: 'abc' }).moreAvailable, page({ more_available: true, next_max_id: 'abc' }).nextMaxId], [true, 'abc']);
  assert.equal(page({ more_available: 'true' }).moreAvailable, false);
  assert.equal(page({ more_available: 1 }).moreAvailable, false);
  assert.equal(page({}).moreAvailable, false);
  assert.equal(page({ next_max_id: 12345 }).nextMaxId, '12345');
  assert.equal(page({ next_max_id: 0 }).nextMaxId, '0');
  for (const cursor of ['', null, undefined, true, {}, [], Number.NaN])
    assert.equal(page({ next_max_id: cursor }).nextMaxId, null, String(cursor));
});

test('parseMediaInfo parses items[0] and nothing else', () => {
  assert.equal(parseMediaInfo(fixture('media_info_reel.json'))!.code, 'DC5-PPwtHHH');
  assert.equal(parseMediaInfo(fixture('media_info_carousel.json'))!.carouselCount, 3);
  const good = photo([candidate(400)]);
  // Only the first entry is read, even when a later one would parse.
  assert.equal(parseMediaInfo({ items: [{ nope: true }, good] }), null);
  assert.equal(parseMediaInfo({ items: [good, { nope: true }] })!.code, 'ABC');
  for (const data of [null, undefined, 'x', [], {}, { items: [] }, { items: 'x' }, { items: [null] }])
    assert.equal(parseMediaInfo(data), null, JSON.stringify(data));
});
