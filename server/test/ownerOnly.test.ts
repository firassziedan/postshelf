import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import type { Database } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { restrictDataDir, restrictLibraryFiles, restrictLibraryOnce } from '../src/db/ownerOnly.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { createTestDb, makeParsedPost, tempDir } from './helpers.ts';

// The library's files are this macOS user's alone (A1): restrictDataDir and restrictLibraryFiles take the group's and
// everyone else's access off what the library made before this version, and nothing else. The server and the CLIs are
// checked end to end in main.test.ts, cli.test.ts and api.auth.test.ts.

const mode = (path: string) => statSync(path).mode & 0o777;

/** Makes `files` (paths relative to `root`, a trailing slash for a folder) with the default umask's modes, 0755 and 0644. */
function tree(root: string, files: string[]): void {
  chmodSync(root, 0o755);
  for (const name of files) {
    const path = join(root, name);
    mkdirSync(name.endsWith('/') ? path : dirname(path), { recursive: true });
    if (!name.endsWith('/')) writeFileSync(path, 'x');
    chmodSync(path, name.endsWith('/') ? 0o755 : 0o644);
  }
}

test("the data dir's top at once, then the rest of the library: only the owner's access is left, the owner's own bits kept", async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const dataDir = tempDir();
  const mediaDir = join(tempDir(), 'media');
  mkdirSync(mediaDir);
  tree(dataDir, ['library.db', 'library.db-wal', 'library.db-shm', 'server.lock', 'backups/library-20261026-120000-migration.db', 'thumbs/A.jpg', 'thumbs/old/', 'imports/']);
  tree(mediaDir, ['chef_ali/P1/01.mp4', 'chef_ali/P1/post.json', 'chef_ali/P2/02.jpg.partial']);
  for (const name of ['tool.sh', 'imports/run.sh']) {
    writeFileSync(join(dataDir, name), '');
    chmodSync(join(dataDir, name), 0o755);
  }

  // On every start: the data dir and what the library keeps at its top, and nothing below.
  restrictDataDir(dataDir);
  for (const dir of ['', 'backups', 'thumbs', 'imports']) assert.equal(mode(join(dataDir, dir)), 0o700, dir);
  for (const file of ['library.db', 'library.db-wal', 'library.db-shm', 'server.lock']) assert.equal(mode(join(dataDir, file)), 0o600, file);
  assert.equal(mode(join(dataDir, 'thumbs/A.jpg')), 0o644, 'nothing is walked before the server listens');
  assert.equal(mode(join(dataDir, 'tool.sh')), 0o755, "what is not the library's stays as it is");

  const done = await restrictLibraryFiles({ dataDir, mediaDir, ownMediaDir: true, downloadDirs: ['chef_ali/P1', 'chef_ali/P2'] });
  assert.equal(done, true);
  assert.equal(mode(join(dataDir, 'thumbs/old')), 0o700);
  for (const file of ['backups/library-20261026-120000-migration.db', 'thumbs/A.jpg']) assert.equal(mode(join(dataDir, file)), 0o600, file);
  assert.equal(mode(join(dataDir, 'imports/run.sh')), 0o700, "the owner's execute bit stays");
  for (const dir of ['', 'chef_ali', 'chef_ali/P1', 'chef_ali/P2']) assert.equal(mode(join(mediaDir, dir)), 0o700, dir);
  for (const file of ['chef_ali/P1/01.mp4', 'chef_ali/P1/post.json', 'chef_ali/P2/02.jpg.partial'])
    assert.equal(mode(join(mediaDir, file)), 0o600, file);
  assert.equal(errors.mock.callCount(), 0);
});

test('nothing is followed through a symlink, nothing deeper than the library is changed, and a missing folder is fine', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const elsewhere = tempDir();
  tree(elsewhere, ['notes.txt', 'shared/', 'posts/P9/01.mp4']);
  const realData = tempDir();
  tree(realData, ['library.db', 'thumbs/old/deep.jpg']);
  symlinkSync(join(elsewhere, 'notes.txt'), join(realData, 'library.db-wal'));
  symlinkSync(join(elsewhere, 'shared'), join(realData, 'thumbs', 'shared-link'));
  const dataDir = join(tempDir(), 'data-link');
  symlinkSync(realData, dataDir); // a data dir that is a symlink is followed: it is the library

  restrictDataDir(dataDir);
  const mediaDir = join(tempDir(), 'media');
  assert.equal(await restrictLibraryFiles({ dataDir, mediaDir, ownMediaDir: true, downloadDirs: [] }), true, 'no downloads, no media folder needed');
  assert.equal(mode(realData), 0o700);
  assert.equal(mode(join(realData, 'library.db')), 0o600);
  assert.equal(mode(join(realData, 'thumbs/old')), 0o700);
  assert.equal(mode(join(realData, 'thumbs/old/deep.jpg')), 0o644, 'three levels down is not the library');
  assert.ok(lstatSync(join(realData, 'library.db-wal')).isSymbolicLink());

  // An owner's folder, or a post's, that is a symlink out of the media folder: nothing behind it changes.
  mkdirSync(mediaDir);
  symlinkSync(join(elsewhere, 'posts'), join(mediaDir, 'chef_ali'));
  mkdirSync(join(mediaDir, 'seademo'));
  symlinkSync(join(elsewhere, 'posts', 'P9'), join(mediaDir, 'seademo', 'P9'));
  const downloadDirs = ['chef_ali/P9', 'seademo/P9'];
  assert.equal(await restrictLibraryFiles({ dataDir, mediaDir, ownMediaDir: false, downloadDirs }), true);
  assert.equal(mode(join(mediaDir, 'seademo')), 0o700);
  const untouched = { '': 0o755, 'notes.txt': 0o644, shared: 0o755, posts: 0o755, 'posts/P9': 0o755, 'posts/P9/01.mp4': 0o644 };
  for (const [path, before] of Object.entries(untouched)) assert.equal(mode(join(elsewhere, path)), before, path || 'elsewhere');
  assert.equal(errors.mock.callCount(), 0);

  // Downloads listed while the media folder is not there (its disk unplugged): not done, and not a failure.
  assert.equal(await restrictLibraryFiles({ dataDir, mediaDir: join(tempDir(), 'unplugged'), ownMediaDir: false, downloadDirs }), false);
  assert.equal(errors.mock.callCount(), 0);
});

test('a media folder the user named keeps everything but the library\'s own download folders as it was', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const dataDir = tempDir();
  const mediaDir = tempDir(); // /Users/Shared/Media, say: a folder that holds other things too
  tree(mediaDir, ['shared/', 'readme.txt', 'DropBox/', 'Family/Photos/a.jpg', 'chef_ali/P1/01.mp4', 'chef_ali/P1/post.json']);
  chmodSync(join(mediaDir, 'DropBox'), 0o733);
  const others = { '': 0o755, shared: 0o755, 'readme.txt': 0o644, DropBox: 0o733, Family: 0o755, 'Family/Photos': 0o755, 'Family/Photos/a.jpg': 0o644 };
  // Only a post's own folder, `<owner>/<shortcode>`, is ever the library's: a stored path that is anything else is not.
  const downloadDirs = ['chef_ali/P1', 'chef_ali/gone', 'Family', 'Family/Photos/a.jpg', '../Family/Photos', '/tmp/x', ''];

  assert.equal(await restrictLibraryFiles({ dataDir, mediaDir, ownMediaDir: false, downloadDirs }), true);
  for (const [path, before] of Object.entries(others)) assert.equal(mode(join(mediaDir, path)), before, path || 'the media folder');
  for (const dir of ['chef_ali', 'chef_ali/P1']) assert.equal(mode(join(mediaDir, dir)), 0o700, dir);
  for (const file of ['chef_ali/P1/01.mp4', 'chef_ali/P1/post.json']) assert.equal(mode(join(mediaDir, file)), 0o600, file);
  assert.equal(errors.mock.callCount(), 0, 'a listed download that is gone is not a failure');
});

test('a default media folder that is a symlink is left as it is, like one the user named: only the downloads change', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const target = tempDir(); // a folder on another disk, say, that others share
  tree(target, ['readme.txt', 'chef_ali/P1/01.mp4']);
  const mediaDir = join(tempDir(), 'media');
  symlinkSync(target, mediaDir);

  assert.equal(await restrictLibraryFiles({ dataDir: tempDir(), mediaDir, ownMediaDir: true, downloadDirs: ['chef_ali/P1'] }), true);
  assert.equal(mode(target), 0o755, 'never changed through the link');
  assert.equal(mode(join(target, 'readme.txt')), 0o644);
  for (const dir of ['chef_ali', 'chef_ali/P1']) assert.equal(mode(join(target, dir)), 0o700, dir);
  assert.equal(mode(join(target, 'chef_ali/P1/01.mp4')), 0o600);
  assert.equal(errors.mock.callCount(), 0);
});

test('a few thousand downloads by a few owners are each tightened, under their owner', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const mediaDir = join(tempDir(), 'media');
  mkdirSync(mediaDir);
  const owners = ['chef_ali', 'seademo', 'nadia.cooks'];
  // Grouped by owner in one pass (a Map): the owners come interleaved, as the library lists them.
  const downloadDirs = Array.from({ length: 3000 }, (_, i) => `${owners[i % owners.length]}/P${i}`);
  tree(mediaDir, downloadDirs.map((dir) => `${dir}/`));

  assert.equal(await restrictLibraryFiles({ dataDir: tempDir(), mediaDir, ownMediaDir: false, downloadDirs }), true);
  const loose = [...owners, ...downloadDirs].filter((dir) => mode(join(mediaDir, dir)) !== 0o700);
  assert.deepEqual(loose, []);
  assert.equal(errors.mock.callCount(), 0);
});

test('the library is tightened once: a start that cannot reach the media folder tries again, and later changes are kept', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const db = createTestDb();
  const id = insertParsedPost(db, makeParsedPost({ shortcode: 'P1', ownerUsername: 'chef_ali' }), { importId: null, source: 'export' });
  db.prepare("UPDATE posts SET download_state = 'done', download_dir = 'chef_ali/P1' WHERE id = ?").run(id);
  const recorded = () => db.prepare("SELECT value FROM settings WHERE key = 'files.ownerOnly'").get() !== undefined;
  const dataDir = tempDir();
  const mediaDir = join(tempDir(), 'media');
  const files = { dataDir, mediaDir, ownMediaDir: false };

  await restrictLibraryOnce(db, files); // the media disk is unplugged
  assert.equal(recorded(), false);
  tree(dataDir, ['thumbs/P1.jpg']);
  mkdirSync(mediaDir);
  tree(mediaDir, ['chef_ali/P1/01.mp4']);
  await restrictLibraryOnce(db, files);
  assert.equal(recorded(), true);
  assert.deepEqual([mode(join(dataDir, 'thumbs/P1.jpg')), mode(join(mediaDir, 'chef_ali')), mode(join(mediaDir, 'chef_ali/P1/01.mp4'))], [0o600, 0o700, 0o600]);

  chmodSync(join(mediaDir, 'chef_ali'), 0o750); // the user shares the downloads with their group, on purpose
  await restrictLibraryOnce(db, files);
  assert.equal(mode(join(mediaDir, 'chef_ali')), 0o750);

  // A failure is reported and not recorded, so that the next start tries again.
  const failing = createTestDb();
  const unreadable = tempDir();
  mkdirSync(join(unreadable, 'thumbs'));
  chmodSync(join(unreadable, 'thumbs'), 0o000); // not even its owner may look inside
  t.after(() => chmodSync(join(unreadable, 'thumbs'), 0o700));
  await restrictLibraryOnce(failing, { dataDir: unreadable, mediaDir, ownMediaDir: false });
  assert.equal(failing.prepare("SELECT 1 FROM settings WHERE key = 'files.ownerOnly'").get(), undefined);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /^warning: other macOS users may be able to read some of .+: EACCES/);

  db.close();
  await restrictLibraryOnce(db, files); // the server closed the database meanwhile: no throw
});

/**
 * Makes the first `call` ('lstat' or 'chmod') on an entry of `folder` reject with `code`, as when that entry went away
 * between `readdir` and the call (ENOENT), or can't be changed (EPERM); every other call is the real one. Returns the
 * path that failed. The mock is lifted when the test ends, and the named imports of `node:fs/promises` follow it.
 */
function failFirstEntry(t: TestContext, call: 'lstat' | 'chmod', folder: string, code: string): () => string | undefined {
  const real = fsp[call] as (...args: unknown[]) => Promise<unknown>;
  let failed: string | undefined;
  const mock = t.mock.method(fsp, call, async (path: string, ...rest: unknown[]) => {
    if (failed === undefined && dirname(path) === folder) {
      failed = path;
      throw Object.assign(new Error(`${code}: simulated, '${path}'`), { code });
    }
    return real(path, ...rest);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return () => failed;
}

const recordedIn = (db: Database) => db.prepare("SELECT 1 FROM settings WHERE key = 'files.ownerOnly'").get() !== undefined;

test('an entry that vanishes mid-pass is skipped: its siblings are tightened, nothing is reported, and the pass counts as done', async (t) => {
  for (const call of ['lstat', 'chmod'] as const) {
    await t.test(`gone before ${call}`, async (t) => {
      const errors = t.mock.method(console, 'error', () => {});
      const db = createTestDb();
      const dataDir = tempDir();
      const names = ['A.jpg', 'B.jpg', 'C.jpg', 'D.jpg'];
      tree(dataDir, names.map((name) => `thumbs/${name}`));
      const failed = failFirstEntry(t, call, join(dataDir, 'thumbs'), 'ENOENT');

      await restrictLibraryOnce(db, { dataDir, mediaDir: join(tempDir(), 'media'), ownMediaDir: false });
      const gone = failed() ?? assert.fail('no entry was looked at');
      for (const name of names.filter((name) => join(dataDir, 'thumbs', name) !== gone)) assert.equal(mode(join(dataDir, 'thumbs', name)), 0o600, name);
      assert.equal(errors.mock.callCount(), 0);
      assert.equal(recordedIn(db), true, 'a vanished file is nothing to try again');
    });
  }
});

test('any other failure on an entry is one warning and the pass goes on with the next entry, and is tried again next start', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const db = createTestDb();
  const dataDir = tempDir();
  const mediaDir = join(tempDir(), 'media');
  mkdirSync(mediaDir);
  const names = ['A.jpg', 'B.jpg', 'C.jpg', 'D.jpg'];
  tree(dataDir, names.map((name) => `thumbs/${name}`));
  tree(mediaDir, ['chef_ali/P1/01.mp4', 'chef_ali/P1/post.json']);
  const id = insertParsedPost(db, makeParsedPost({ shortcode: 'P1', ownerUsername: 'chef_ali' }), { importId: null, source: 'export' });
  db.prepare("UPDATE posts SET download_state = 'done', download_dir = 'chef_ali/P1' WHERE id = ?").run(id);
  const failed = failFirstEntry(t, 'chmod', join(dataDir, 'thumbs'), 'EPERM'); // a file of another user's, say

  await restrictLibraryOnce(db, { dataDir, mediaDir, ownMediaDir: false });
  const refused = failed() ?? assert.fail('no entry was changed');
  for (const name of names.filter((name) => join(dataDir, 'thumbs', name) !== refused)) assert.equal(mode(join(dataDir, 'thumbs', name)), 0o600, name);
  assert.equal(mode(refused), 0o644);
  for (const file of ['chef_ali/P1/01.mp4', 'chef_ali/P1/post.json']) assert.equal(mode(join(mediaDir, file)), 0o600, `the downloads are still reached: ${file}`);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /^warning: other macOS users may be able to read some of .+: EPERM/);
  assert.equal(recordedIn(db), false);
});

test('a folder that cannot be listed (EACCES) is one warning, and the folders and downloads after it are still tightened', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const db = createTestDb();
  const dataDir = tempDir();
  const mediaDir = join(tempDir(), 'media');
  mkdirSync(mediaDir);
  tree(dataDir, ['backups/old.db', 'thumbs/A.jpg', 'imports/']);
  tree(mediaDir, ['chef_ali/P1/01.mp4', 'chef_ali/P2/02.jpg']);
  for (const [code, dir] of [['P1', 'chef_ali/P1'], ['P2', 'chef_ali/P2']] as const) {
    const id = insertParsedPost(db, makeParsedPost({ shortcode: code, ownerUsername: 'chef_ali' }), { importId: null, source: 'export' });
    db.prepare("UPDATE posts SET download_state = 'done', download_dir = ? WHERE id = ?").run(dir, id);
  }
  // The first folder of each kind: not even its owner may look inside.
  for (const dir of [join(dataDir, 'backups'), join(mediaDir, 'chef_ali/P1')]) {
    chmodSync(dir, 0o000);
    t.after(() => chmodSync(dir, 0o700));
  }

  await restrictLibraryOnce(db, { dataDir, mediaDir, ownMediaDir: false });
  assert.equal(mode(join(dataDir, 'thumbs/A.jpg')), 0o600);
  assert.equal(mode(join(mediaDir, 'chef_ali/P2/02.jpg')), 0o600);
  assert.equal(errors.mock.callCount(), 2, 'one for the data dir and one for the media folder');
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /some of .+: EACCES/);
  assert.match(String(errors.mock.calls[1]?.arguments[0]), /some of .+: EACCES/);
  assert.equal(recordedIn(db), false);
});
