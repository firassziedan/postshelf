import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Database } from 'node:sqlite';
import { DEFAULT_QUERY } from '../../shared/types.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { applyBulk } from '../src/library/bulk.ts';
import { ValidationError } from '../src/library/errors.ts';
import { getPost } from '../src/library/posts.ts';
import { getProfile, listProfiles, ownerPostCount } from '../src/library/profiles.ts';
import { listPosts } from '../src/library/query.ts';
import { createTestDb, makeParsedPost, seedLibrary } from './helpers.ts';

let db: Database;
let s: ReturnType<typeof seedLibrary>;
let n = 0;
/** Saves one more post of `owner` (with `name` as its display name); returns its id. */
const add = (owner: string, name: string | null = owner, savedAt = 700 + n) =>
  insertParsedPost(
    db,
    makeParsedPost({ shortcode: `X${++n}`, savedAt, ownerUsername: owner, ownerName: name }),
    { importId: null, source: 'export' },
  );

beforeEach(() => {
  db = createTestDb();
  s = seedLibrary(db);
});

test('an account has a profile from its third saved post on, most saved first and ties A to Z', () => {
  // seedLibrary: chef_ali has 2 posts, the others 1 each.
  assert.deepEqual(listProfiles(db), { total: 0, profiles: [] });
  add('chef_ali');
  for (let i = 0; i < 4; i++) add('zaha', 'زها');
  for (let i = 0; i < 3; i++) add('aya.reads');
  const { total, profiles } = listProfiles(db);
  assert.equal(total, 3);
  // aya.reads: 1 seeded + 3 = 4, tied with zaha, so A to Z.
  assert.deepEqual(profiles, [
    { username: 'aya.reads', name: 'aya.reads', count: 4 },
    { username: 'zaha', name: 'زها', count: 4 },
    { username: 'chef_ali', name: 'chef_ali', count: 3 },
  ]);
});

test('a limit keeps the first profiles but the total still counts them all', () => {
  for (const owner of ['a1', 'a2', 'a3']) for (let i = 0; i < 3; i++) add(owner);
  const { total, profiles } = listProfiles(db, { limit: 2 });
  assert.equal(total, 3);
  assert.deepEqual(profiles.map((p) => p.username), ['a1', 'a2']);
});

test('a profile without a display name has null, and its newest post with a name gives it', () => {
  add('nameless', '');
  add('nameless', null);
  add('nameless', '');
  assert.equal(listProfiles(db).profiles[0]?.name, null);
  add('nameless', 'Old name');
  add('nameless', 'New name');
  add('nameless', '');
  assert.equal(listProfiles(db).profiles[0]?.name, 'New name');
  assert.equal(getProfile(db, 'nameless')?.name, 'New name');
});

test('a profile counts its watched posts, and is null for an account with no saved post', () => {
  add('chef_ali');
  db.prepare("UPDATE posts SET watched_at = 1 WHERE id = ?").run(s.p2);
  assert.deepEqual(getProfile(db, 'chef_ali'), { username: 'chef_ali', name: 'chef_ali', count: 3, watched: 1 });
  assert.equal(getProfile(db, 'nobody'), null);
  // Under the minimum still answers: a profile link keeps working.
  assert.equal(getProfile(db, 'seademo')?.count, 1);
});

test("a post says how many of its account's posts are saved", () => {
  assert.equal(getPost(db, s.p2)?.ownerPostCount, 2);
  assert.equal(getPost(db, s.p6)?.ownerPostCount, 0); // no account
  assert.equal(ownerPostCount(db, null), 0);
});

test('the account filter lists only that account, in every view, and with the other filters', () => {
  const ids = (q: Partial<typeof DEFAULT_QUERY>) =>
    listPosts(db, { ...DEFAULT_QUERY, ...q }, 0, 50).items.map((i) => i.id);
  assert.deepEqual(ids({ view: 'all', owner: 'chef_ali' }), [s.p5, s.p2]);
  assert.deepEqual(ids({ view: 'all', owner: 'chef_ali', kinds: ['post'] }), [s.p2]);
  assert.deepEqual(ids({ view: 'removed', owner: 'chef_ali' }), [s.p5]);
  assert.deepEqual(ids({ view: 'all', owner: 'nobody' }), []);
  assert.throws(() => listPosts(db, { ...DEFAULT_QUERY, owner: '' }, 0, 50), ValidationError);
  assert.throws(() => listPosts(db, { ...DEFAULT_QUERY, owner: 7 as unknown as string }, 0, 50), ValidationError);
});

test('a bulk action over a profile changes only that account', () => {
  const { affected } = applyBulk(
    db,
    { query: { ...DEFAULT_QUERY, view: 'all', owner: 'chef_ali' }, excludeIds: [] },
    { type: 'watched', value: true },
  );
  assert.equal(affected, 2);
  const watched = db.prepare('SELECT id FROM posts WHERE watched_at IS NOT NULL ORDER BY id').all().map((r) => r.id);
  assert.deepEqual(watched, [s.p2, s.p4, s.p5].sort((a, b) => a - b));
});

test('posts in the Trash count for no profile, and a profile under the minimum once they are trashed is gone', () => {
  // chef_ali: 2 seeded (p2, p5) + 2 more = 4.
  const extra = [add('chef_ali'), add('chef_ali')];
  db.prepare('UPDATE posts SET watched_at = 1000 WHERE id = ?').run(s.p2);
  assert.deepEqual(listProfiles(db).profiles, [{ username: 'chef_ali', name: 'chef_ali', count: 4 }]);
  applyBulk(db, { ids: [s.p2] }, { type: 'trash', value: true });
  assert.deepEqual(listProfiles(db).profiles, [{ username: 'chef_ali', name: 'chef_ali', count: 3 }]);
  assert.deepEqual(getProfile(db, 'chef_ali'), { username: 'chef_ali', name: 'chef_ali', count: 3, watched: 0 });
  assert.equal(ownerPostCount(db, 'chef_ali'), 3);
  assert.equal(listPosts(db, { ...DEFAULT_QUERY, view: 'all', owner: 'chef_ali' }, 0, 10).total, 3);
  applyBulk(db, { ids: [extra[0]!] }, { type: 'trash', value: true });
  assert.deepEqual(listProfiles(db), { total: 0, profiles: [] });
  applyBulk(db, { ids: [s.p2, extra[0]!] }, { type: 'trash', value: false });
  assert.equal(listProfiles(db).profiles[0]?.count, 4);
});
