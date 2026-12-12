import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { Database } from 'node:sqlite';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import type { LibraryQuery } from '../../shared/types.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { ValidationError } from '../src/library/errors.ts';
import { getPost } from '../src/library/posts.ts';
import { DOWNLOADED, listIdsQuery, listPosts, selectListIds, selectPostIds } from '../src/library/query.ts';
import { ftsMatches, MAX_CONDITIONS, parseSearch } from '../src/library/search.ts';
import { GROUPINGS } from '../../shared/query.ts';
import { createTestDb, makeParsedPost, seedLibrary } from './helpers.ts';

let db: Database;
let s: ReturnType<typeof seedLibrary>;
before(() => {
  db = createTestDb();
  s = seedLibrary(db);
});

const ids = (q: Partial<LibraryQuery>, o = 0, l = 50) =>
  listPosts(db, { ...DEFAULT_QUERY, ...q }, o, l).items.map((i) => i.id);

test('views and default sort', () => {
  const { p1, p2, p3, p4, p5, p6 } = s;
  // The default view is unwatched, which leaves out P4 (watched) and P5 (removed from Instagram).
  assert.deepEqual(ids({}), [p6, p3, p2, p1]);
  assert.deepEqual(ids({ view: 'watched' }), [p4]);
  assert.deepEqual(ids({ view: 'removed' }), [p5]);
  // P5 is removed and unwatched: it is in Removed (and All) but not in Unwatched.
  assert.ok(ids({ view: 'removed' }).includes(p5));
  assert.ok(ids({ view: 'all' }).includes(p5));
  assert.ok(!ids({ view: 'unwatched' }).includes(p5));
  assert.equal(listPosts(db, { ...DEFAULT_QUERY, view: 'all' }, 0, 50).total, 6);
});

test('sorts', () => {
  const { p1, p2, p3, p4, p5, p6 } = s;
  assert.equal(ids({ sort: 'saved_asc' })[0], p1);
  // aya.reads < cairo… < chef_ali (newest first) < seademo; null owner last
  assert.deepEqual(ids({ view: 'all', sort: 'owner_asc' }), [p4, p1, p5, p2, p3, p6]);
});

test('filters', () => {
  const { p1, p2, p3, p4, p5, L, L2, F } = s;
  assert.deepEqual(ids({ kinds: ['tv'] }), [p3]);
  assert.deepEqual(ids({ view: 'all', kinds: ['reel', 'tv'] }), [p5, p4, p3, p1]);
  assert.deepEqual(ids({ labelIds: [L] }), [p2, p1]);
  assert.deepEqual(ids({ labelIds: [L, L2] }), [p2]); // AND
  assert.deepEqual(ids({ folderId: F }), [p3]);
  assert.deepEqual(ids({ view: 'all', savedFrom: 200, savedTo: 400 }), [p4, p3, p2]);
  assert.deepEqual(ids({ view: 'all', savedFrom: 500 }).length, 2);
  assert.deepEqual(ids({ view: 'all', savedTo: 99 }), []);
});

test('search: Arabic, substring, @owner, #tag, mixed', () => {
  const { p1, p2, p3, p5 } = s;
  assert.deepEqual(ids({ q: 'طبخ' }), [p2]);
  assert.deepEqual(ids({ q: 'الطبخ' }), [p2]);
  assert.deepEqual(ids({ q: 'قاهر' }), [p1]);
  assert.deepEqual(ids({ view: 'all', q: '@chef_ali' }), [p5, p2]);
  assert.deepEqual(ids({ q: '#sea' }), [p3]);
  assert.deepEqual(ids({ q: 'plans @seademo' }), [p3]);
  assert.deepEqual(ids({ view: 'all', q: 'c++' }), [p5]);
});

test('search folds case, diacritics and short words', () => {
  const { p2, p3 } = s;
  assert.deepEqual(ids({ q: 'PLANS' }), [p3]);
  assert.deepEqual(ids({ q: 'الطَّبْخ' }), [p2]); // diacritics in the query are folded
  assert.deepEqual(ids({ q: '@Chef_Ali #FOOD' }), [p2]);
  assert.deepEqual(ids({ view: 'all', q: 'ch' }), [s.p5, p2]); // under 3 characters: word-prefix match
  assert.deepEqual(ids({ q: 'zzzz' }), []);
  assert.deepEqual(ids({ q: '#nosuchtag' }), []);
  assert.deepEqual(ids({ q: '@nobody' }), []);
});

test('a short search made only of emoji or punctuation finds the posts that contain it', () => {
  const fresh = createTestDb();
  const { p3, p5 } = seedLibrary(fresh); // P3: "Reality 😂", P5: "c++"
  const add = (shortcode: string, caption: string, savedAt: number) =>
    insertParsedPost(fresh, makeParsedPost({ shortcode, caption, savedAt }), { importId: null, source: 'export' });
  const twice = add('P7', 'so funny 😂😂', 700);
  const heart = add('P8', 'love it ❤️ ?!', 800);
  const find = (q: string) => listPosts(fresh, { ...DEFAULT_QUERY, view: 'all', q }, 0, 10).items.map((i) => i.id);

  assert.deepEqual(find('😂'), [twice, p3]);
  assert.deepEqual(find('😂😂'), [twice]);
  assert.deepEqual(find('++'), [p5]);
  assert.deepEqual(find('?!'), [heart]);
  assert.deepEqual(find('❤️'), [heart], 'the variation selector is folded away on both sides');
  assert.deepEqual(find('🔥'), [], 'nothing contains it: nothing, rather than the whole library');
  assert.deepEqual(find('😂 funny'), [twice], 'and it combines with words');
});

test('search ignores invisible format characters', () => {
  const rlm = createTestDb();
  const id = insertParsedPost(
    rlm,
    makeParsedPost({ shortcode: 'RLM', caption: 'ال‏طبخ' }),
    { importId: null, source: 'export' },
  );
  const find = (q: string) =>
    listPosts(rlm, { ...DEFAULT_QUERY, q }, 0, 10).items.map((i) => i.id);
  assert.deepEqual(find('الطبخ'), [id]);
  assert.deepEqual(find('ال‏طبخ'), [id]);
  assert.deepEqual(find('‏@nobody'), []);
});

test('ftsMatches joins each index\'s quoted phrases with AND, one MATCH per index', () => {
  assert.deepEqual(ftsMatches([]), { trigram: null, words: null, plain: [] });
  assert.deepEqual(ftsMatches(['pasta', 'night']), { trigram: '"pasta" AND "night"', words: null, plain: [] });
  assert.deepEqual(ftsMatches(['go', 'ou']), { trigram: null, words: '"go"* AND "ou"*', plain: [] });
  assert.deepEqual(ftsMatches(['go', 'pasta', '😂', 'c+']), { trigram: '"pasta"', words: '"go"* AND "c"*', plain: ['😂'] });
  // A double quote inside a term is doubled, so it stays part of the phrase and can never close it.
  assert.deepEqual(ftsMatches(['"hello"', 'x" OR "y']), {
    trigram: '"""hello""" AND "x"" OR ""y"',
    words: null,
    plain: [],
  });
  assert.deepEqual(ftsMatches(['الطبخ', 'وصفه', 'في']), { trigram: '"الطبخ" AND "وصفه"', words: '"في"*', plain: [] });
});

test('a search of several words finds the posts that hold every one of them, in any order', () => {
  const fresh = createTestDb();
  const add = (shortcode: string, caption: string, savedAt: number) =>
    insertParsedPost(fresh, makeParsedPost({ shortcode, caption, savedAt }), { importId: null, source: 'export' });
  const both = add('W1', 'Pasta night at home', 100);
  add('W2', 'pasta for lunch', 200);
  const sky = add('W3', 'night sky', 300);
  const recipe = add('W4', 'وصفة الطَّبْخ السهلة', 400);
  const kitchen = add('W5', 'الطبخ في البيت', 500);
  add('W6', 'وصفة سريعة', 600);
  const going = add('W7', 'going out for pasta', 700);
  const home = add('W8', 'going home', 800);
  const quoted = add('W9', 'he said "hello" twice', 900);
  const plain = add('W10', 'hello there, twice', 1000);
  const find = (q: string) => listPosts(fresh, { ...DEFAULT_QUERY, view: 'all', q }, 0, 50).items.map((i) => i.id);

  // Two Latin words, and substrings of them
  assert.deepEqual(find('pasta night'), [both]);
  assert.deepEqual(find('NIGHT pasta'), [both]);
  assert.deepEqual(find('ast igh'), [both]);
  assert.deepEqual(find('night'), [sky, both]);
  // Two Arabic words, diacritics and ة folded on both sides
  assert.deepEqual(find('وصفة الطبخ'), [recipe]);
  assert.deepEqual(find('طبخ وصفه'), [recipe]);
  assert.deepEqual(find('الطَّبْخ'), [kitchen, recipe]);
  // A short word (a word prefix) with a long one (a substring), and two short ones
  assert.deepEqual(find('go pasta'), [going]);
  assert.deepEqual(find('pasta go'), [going]);
  assert.deepEqual(find('go ou'), [going]);
  assert.deepEqual(find('ho go'), [home]);
  // A term with double quotes is looked for with its quotes, and no FTS syntax inside it is read
  assert.deepEqual(find('"hello" twice'), [quoted]);
  assert.deepEqual(find('hello twice'), [plain, quoted]);
  assert.deepEqual(find('he"llo twice'), []);
  assert.deepEqual(find('pasta OR sky'), [], 'OR is a word to find, not an operator');
  assert.deepEqual(find('pasta NOT night'), [], 'and so is NOT');
});

test('search never throws on FTS syntax', () => {
  const probes = ['"', '*', '-foo', 'a OR b', '(', 'NEAR(', "'", '""', '   ', 'x"y', 'foo*', 'AND'];
  for (const q of [...probes, '^a', 'a:b', '{x}', '@', '#', '@"', '#(', '\\', 'NOT', 'NEAR/2'])
    assert.doesNotThrow(() => listPosts(db, { ...DEFAULT_QUERY, q }, 0, 10), q);
  // every string of up to three characters drawn from FTS operators and letters
  const alphabet = ['"', "'", '*', '-', '+', '(', ')', ':', '^', ' ', '@', '#', 'a', 'ا'];
  let strings = [''];
  for (let length = 1; length <= 3; length++) {
    strings = strings.flatMap((prefix) => alphabet.map((c) => prefix + c));
    for (const q of strings)
      assert.doesNotThrow(() => listPosts(db, { ...DEFAULT_QUERY, q }, 0, 10), JSON.stringify(q));
  }
  // nothing searchable in the box means no text filter at all
  assert.equal(listPosts(db, { ...DEFAULT_QUERY, q: '   ' }, 0, 10).total, 4);
  // a lone quote is looked for as it is, like any short term with no letter or digit
  assert.deepEqual(ids({ view: 'all', q: '"' }), [s.p5]);
  assert.deepEqual(ids({ view: 'all', q: '"quoted"' }), [s.p5]);
});

test('search never throws on control characters or oversized input', () => {
  // NUL would cut an FTS phrase short; other control characters just separate words
  const controls = ['abc\u0000def', 'abcd\u0000', '\u0000', 'ab\u0000', '@\u0000x', '#a\u0001b'];
  for (const q of [...controls, 'abc\ndef\tghi'])
    assert.doesNotThrow(() => listPosts(db, { ...DEFAULT_QUERY, q }, 0, 10), JSON.stringify(q));
  assert.deepEqual(ids({ q: 'plans\u0000reality' }), [s.p3]); // both words still apply
  // each kind of condition is capped, so thousands cannot exceed SQLite's expression depth
  const many = (prefix: string, mark = '') =>
    Array.from({ length: 2_000 }, (_, i) => `${mark}${prefix}${i}`).join(' ');
  for (const q of [many('term'), many('u', '@'), many('t', '#'), many('ab')])
    assert.doesNotThrow(() => listPosts(db, { ...DEFAULT_QUERY, q }, 0, 10), q.slice(0, 20));
  const labelIds = Array.from({ length: 2_000 }, (_, i) => i + 1);
  assert.doesNotThrow(() => listPosts(db, { ...DEFAULT_QUERY, labelIds }, 0, 10));
  assert.doesNotThrow(() => selectPostIds(db, { ...DEFAULT_QUERY, labelIds, q: many('term') }));
});

test('pagination and card shape', () => {
  const { p2, p3, L, L2 } = s;
  const r = listPosts(db, DEFAULT_QUERY, 1, 2);
  assert.equal(r.total, 4);
  assert.deepEqual(r.items.map((i) => i.id), [p3, p2]);
  assert.deepEqual(listPosts(db, DEFAULT_QUERY, 10, 2).items, []);
  const c = listPosts(db, { ...DEFAULT_QUERY, q: '@chef_ali', view: 'all' }, 0, 10).items.find(
    (i) => i.id === p2,
  )!;
  assert.deepEqual(
    { ...c },
    {
      id: p2,
      shortcode: 'P2',
      url: c.url,
      kind: 'post',
      ownerUsername: 'chef_ali',
      captionPreview: 'وصفة الطَّبْخ السهلة',
      savedAt: 200,
      watched: false,
      removed: false,
      hasNote: false,
      labelIds: [L, L2].sort((a, b) => a - b),
      folderIds: [],
      thumbVersion: null,
      downloadState: 'none',
      igStatus: 'unknown',
      isPrivate: null,
      mediaType: null,
    },
  );
});

test('card flags, folders, null owner and long captions', () => {
  const fresh = createTestDb();
  const { p3, p4, p5, p6, F } = seedLibrary(fresh);
  fresh
    .prepare("UPDATE posts SET note = 'remember', caption = ? WHERE id = ?")
    .run('😂'.repeat(200), p6);
  const cards = new Map(
    listPosts(fresh, { ...DEFAULT_QUERY, view: 'all' }, 0, 50).items.map((c) => [c.id, c]),
  );
  assert.equal(cards.get(p4)!.watched, true);
  assert.equal(cards.get(p5)!.removed, true);
  assert.equal(cards.get(p3)!.removed, false);
  assert.deepEqual(cards.get(p3)!.folderIds, [F]);
  const long = cards.get(p6)!;
  assert.equal(long.ownerUsername, null);
  assert.equal(long.hasNote, true);
  assert.equal(long.captionPreview, '😂'.repeat(140)); // cut on characters, never inside an emoji
});

test('selectPostIds honours exclusions', () => {
  const { p1, p2, p3, p4, p5, p6 } = s;
  const all: LibraryQuery = { ...DEFAULT_QUERY, view: 'all' };
  const sorted = (xs: number[]) => xs.sort((a, b) => a - b);
  assert.deepEqual(selectPostIds(db, all), [p6, p5, p4, p3, p2, p1]); // the query's sort order
  assert.deepEqual(sorted(selectPostIds(db, all)), [p1, p2, p3, p4, p5, p6]);
  assert.deepEqual(sorted(selectPostIds(db, all, [p1])), [p2, p3, p4, p5, p6]);
  assert.deepEqual(selectPostIds(db, { ...DEFAULT_QUERY, q: '@chef_ali' }, [p5]), [p2]);
  assert.deepEqual(selectPostIds(db, all, [p1, p2, p3, p4, p5, p6]), []);
  // thousands of exclusions must not hit SQLite's bound-variable limit
  const many = Array.from({ length: 50_000 }, (_, i) => 1_000 + i);
  assert.deepEqual(sorted(selectPostIds(db, all, [p1, ...many])), [p2, p3, p4, p5, p6]);
});

test('Downloaded view and Private filter', () => {
  const fresh = createTestDb();
  const { p1, p2, p3, p5 } = seedLibrary(fresh);
  const set = (id: number, assignment: string) => fresh.prepare(`UPDATE posts SET ${assignment} WHERE id = ?`).run(id);
  set(p1, "download_state = 'done'");
  set(p2, 'owner_is_private = 1');
  set(p3, 'owner_is_private = 0');
  set(p5, "download_state = 'queued'"); // on its way, not downloaded yet
  const find = (q: Partial<LibraryQuery>) =>
    listPosts(fresh, { ...DEFAULT_QUERY, ...q }, 0, 50).items.map((i) => i.shortcode);

  assert.deepEqual(find({ view: 'downloaded' }), ['P1']);
  assert.deepEqual(find({ view: 'all', isPrivate: true }), ['P2']);
  assert.deepEqual(find({ view: 'all', isPrivate: false }), ['P3'], 'unknown matches neither side');
  assert.equal(find({ view: 'all', isPrivate: null }).length, 6);
  assert.deepEqual(find({ view: 'downloaded', isPrivate: true }), []);
  assert.deepEqual(selectPostIds(fresh, { ...DEFAULT_QUERY, view: 'all', isPrivate: true }), [p2]);
  assert.deepEqual(selectPostIds(fresh, { ...DEFAULT_QUERY, view: 'downloaded' }, [p1]), []);

  set(p1, 'owner_is_private = 1');
  assert.deepEqual(find({ view: 'downloaded', isPrivate: true }), ['P1']);
  assert.deepEqual(find({ view: 'all', isPrivate: true }), ['P2', 'P1']);
});

test('finding the downloaded posts seeks the partial index rather than scanning every post', () => {
  const plan = (sql: string) =>
    db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => row.detail)
      .join(' | ');
  // It runs for the sidebar's count on every page load, so on a big library a scan would be felt.
  assert.match(plan(`SELECT count(*) FROM posts WHERE ${DOWNLOADED}`), /USING COVERING INDEX posts_download/);
  assert.match(plan(`SELECT posts.id FROM posts WHERE ${DOWNLOADED} ORDER BY posts.saved_at DESC`), /posts_download/);
});

const planOf = (database: Database, sql: string, params: readonly (string | number)[] = []) =>
  database
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => row.detail)
    .join(' | ');

test('the list\'s id snapshot reads only the covering index, for every filter and grouping, with no sort', () => {
  // GET /api/posts/ids runs this on every list or filter change; a plan that leaves posts_list reads every matching
  // post's row (~100 ms on 72,000 real posts) yet stays fast on test-sized rows, so the plan is what is pinned here.
  const lists: Partial<LibraryQuery>[] = [
    {},
    { view: 'watched' },
    { kinds: ['reel'] },
    { isPrivate: true },
    { q: '@chef_ali' },
    { sort: 'saved_asc' },
    ...GROUPINGS.filter((g) => g !== 'none').map((group) => ({ group })),
  ];
  for (const list of lists) {
    const q = { ...DEFAULT_QUERY, ...list };
    const { sql, params } = listIdsQuery(q, [], q.group);
    const plan = planOf(db, sql, params);
    assert.match(plan, /SCAN posts USING COVERING INDEX posts_list/, JSON.stringify(list));
    assert.doesNotMatch(plan, /TEMP B-TREE/, JSON.stringify(list));
  }
});

test('a search walks the covering index in saved order and checks each post against the matches', () => {
  // Without the unary plus SQLite drives the query from the matches: a row lookup per match, then a sort. With it,
  // posts_list is read in order and each id is probed against the match list, which needs posts_list to cover the rest.
  for (const q of ['the', 'plans reality', 'الطبخ', 'وصفه الطبخ', 'ch', 'ch plans']) {
    const { sql, params } = listIdsQuery({ ...DEFAULT_QUERY, q });
    const plan = planOf(db, sql, params);
    assert.match(plan, /SCAN posts USING COVERING INDEX posts_list/, q);
    assert.doesNotMatch(plan, /TEMP B-TREE/, q);
    assert.doesNotMatch(plan, /INTEGER PRIMARY KEY/, q);
  }
});

test('the ids of a grouped list still come from one query, and a bulk action over it reads ids alone', () => {
  const grouped = { ...DEFAULT_QUERY, group: 'type' as const };
  assert.match(listIdsQuery(grouped, [], 'type').sql, /AS value/);
  assert.doesNotMatch(listIdsQuery(grouped).sql, /AS value/, 'q.group alone does not add the grouping value');
  const options = { timeZone: 'UTC', now: 0 };
  assert.deepEqual(
    [...selectListIds(db, grouped, options).ids].sort((a, b) => a - b),
    [...selectPostIds(db, grouped)].sort((a, b) => a - b),
  );
  assert.throws(() => listIdsQuery(DEFAULT_QUERY, [], 'bogus' as LibraryQuery['group']), ValidationError);
});

test('migration v5 adds the covering index posts_list and keeps posts_saved_at', () => {
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'posts'")
    .all()
    .map((row) => row.name);
  assert.ok(indexes.includes('posts_list'));
  assert.ok(indexes.includes('posts_saved_at'));
  const columns = db
    .prepare("SELECT name FROM pragma_index_info('posts_list') ORDER BY seqno")
    .all()
    .map((row) => row.name);
  assert.deepEqual(columns, [
    'saved_at',
    'id',
    'watched_at',
    'removed_at',
    'kind',
    'owner_is_private',
    'owner_username',
    'taken_at',
    'download_state',
    'trashed_at',
  ]);
});

test('cards and details carry what enrichment and downloads recorded', () => {
  const fresh = createTestDb();
  const { p1, p2, p3 } = seedLibrary(fresh);
  fresh
    .prepare(
      `UPDATE posts SET thumb_path = 'a.jpg', enriched_at = 555, ig_status = 'ok', owner_is_private = 1, media_type = 8,
              taken_at = 1700000000, duration_s = 12.5, carousel_count = 4, download_state = 'done',
              download_bytes = 4096, downloaded_at = 1700000500
       WHERE id = ?`,
    )
    .run(p1);
  // A thumbnail version needs a thumbnail: enriched without one is no version, and an odd media type is none.
  fresh.prepare("UPDATE posts SET enriched_at = 556, ig_status = 'unavailable', media_type = 3, owner_is_private = 0 WHERE id = ?").run(p2);
  fresh.prepare("UPDATE posts SET download_state = 'failed', download_error = 'disk full' WHERE id = ?").run(p3);

  const cards = new Map(listPosts(fresh, { ...DEFAULT_QUERY, view: 'all' }, 0, 50).items.map((c) => [c.id, c]));
  const picked = (id: number) => {
    const { thumbVersion, downloadState, igStatus, isPrivate, mediaType } = cards.get(id)!;
    return { thumbVersion, downloadState, igStatus, isPrivate, mediaType };
  };
  assert.deepEqual(picked(p1), { thumbVersion: 555, downloadState: 'done', igStatus: 'ok', isPrivate: true, mediaType: 8 });
  assert.deepEqual(picked(p2), {
    thumbVersion: null,
    downloadState: 'none',
    igStatus: 'unavailable',
    isPrivate: false,
    mediaType: null,
  });
  assert.equal(picked(p3).downloadState, 'failed');

  const none = { takenAt: null, durationS: null, carouselCount: null, downloadError: null, downloadBytes: null, downloadedAt: null };
  const detail = (id: number) => {
    const { takenAt, durationS, carouselCount, downloadError, downloadBytes, downloadedAt } = getPost(fresh, id)!;
    return { takenAt, durationS, carouselCount, downloadError, downloadBytes, downloadedAt };
  };
  assert.deepEqual(detail(p1), {
    takenAt: 1700000000,
    durationS: 12.5,
    carouselCount: 4,
    downloadError: null,
    downloadBytes: 4096,
    downloadedAt: 1700000500,
  });
  assert.deepEqual(detail(p2), none);
  assert.deepEqual(detail(p3), { ...none, downloadError: 'disk full' });
  assert.equal(getPost(fresh, 'P1')!.thumbVersion, 555, 'by shortcode too');
});

test('an unknown view or sort throws instead of failing open', () => {
  // 'bogus' must not widen to "all posts"; inherited keys like '__proto__' or 'toString' must not pass as known
  for (const bad of ['bogus', '__proto__', 'toString', 'constructor', '']) {
    const view = { ...DEFAULT_QUERY, view: bad as LibraryQuery['view'] };
    const sort = { ...DEFAULT_QUERY, sort: bad as LibraryQuery['sort'] };
    for (const q of [view, sort]) {
      assert.throws(() => listPosts(db, q, 0, 10), ValidationError, bad);
      assert.throws(() => selectPostIds(db, q), ValidationError, bad);
    }
  }
  // The same holds for the private filter: anything but true, false or null would select the whole library.
  for (const bad of ['yes', '1', 1, 0, {}]) {
    const q = { ...DEFAULT_QUERY, isPrivate: bad as unknown as boolean };
    assert.throws(() => listPosts(db, q, 0, 10), ValidationError, String(bad));
    assert.throws(() => selectPostIds(db, q), ValidationError, String(bad));
  }
});

test('parseSearch splits owners, tags and terms', () => {
  assert.deepEqual(parseSearch(''), { terms: [], owners: [], tags: [] });
  assert.deepEqual(parseSearch('  Plans   @SeaDEMO #Sea  الطَّبْخ '), {
    terms: ['plans', 'الطبخ'],
    owners: ['seademo'],
    tags: ['sea'],
  });
  assert.deepEqual(parseSearch('@ # ##x @@y'), { terms: [], owners: ['y'], tags: ['x'] });
  assert.deepEqual(parseSearch('c++ a-b'), { terms: ['c++', 'a-b'], owners: [], tags: [] });
  assert.deepEqual(parseSearch('abc\u0000def\nghi'), {
    terms: ['abc', 'def', 'ghi'],
    owners: [],
    tags: [],
  });
  const crowd = parseSearch(Array.from({ length: 100 }, (_, i) => `w${i} @o${i} #t${i}`).join(' '));
  assert.equal(crowd.terms.length, MAX_CONDITIONS);
  assert.equal(crowd.owners.length, MAX_CONDITIONS);
  assert.equal(crowd.tags.length, MAX_CONDITIONS);
  assert.equal(crowd.terms[0], 'w0'); // the first ones are kept
});
