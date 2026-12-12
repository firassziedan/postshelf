import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { conflictMessage } from '../src/cli/import.ts';
import { openDatabase } from '../src/db/connection.ts';
import { MIGRATIONS, migrate } from '../src/db/migrations.ts';
import { commitImport, discardImport } from '../src/import/importer.ts';
import { ConflictError } from '../src/library/errors.ts';
import { seedLibrary, tempDir, writeExport } from './helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli/import.ts', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

function runCli(dataDir: string, args: string[], input = '') {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, IGD_DATA_DIR: dataDir },
    input,
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

function scalar(dataDir: string, sql: string): number {
  const db = openDatabase(join(dataDir, 'library.db'));
  try {
    return Number((db.prepare(sql).get() as { n: number }).n);
  } finally {
    db.close();
  }
}

const exported = () =>
  writeExport([
    { code: 'A', savedAt: 100 },
    { code: 'B', savedAt: 200 },
    { code: 'C', savedAt: 300 },
  ]);

test('--yes imports without asking and prints the preview, the result and the backup', () => {
  const dir = tempDir();
  const file = exported();
  const first = runCli(dir, [file, '--yes']);
  assert.equal(first.status, 0, first.err);
  assert.match(
    first.out,
    /items 3 · unreadable 0 · duplicates 0 · new 3 · already 0 · will mark removed 0 · will restore 0 · will fix saved date 0\n/,
  );
  assert.match(first.out, /Not checking for removed posts: no earlier saves/);
  assert.match(first.out, /added 3 · marked removed 0 · restored 0\n/);
  const backup = /^backup: (.+)$/m.exec(first.out)?.[1];
  assert.ok(backup && existsSync(backup) && backup.startsWith(join(dir, 'backups')), first.out);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 3);

  const again = runCli(dir, [file, '-y']);
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, /new 0 · already 3 · will mark removed 0 · will restore 0 · will fix saved date 0\n/);
  assert.doesNotMatch(again.out, /Not checking/);
  assert.match(again.out, /added 0 · marked removed 0 · restored 0\n/);
  assert.match(again.out, /^backup: none — nothing changed, no backup needed$/m);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 3);
});

test("the import keeps the library this macOS user's alone: the files it makes, and the ones already there", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;
  const dir = join(tempDir(), 'library'); // made by the CLI
  const first = runCli(dir, [exported(), '--yes']);
  assert.equal(first.status, 0, first.err);
  const backup = /^backup: (.+)$/m.exec(first.out)?.[1] ?? assert.fail(first.out);
  assert.deepEqual([mode(dir), mode(join(dir, 'library.db')), mode(join(dir, 'backups')), mode(backup)], [0o700, 0o600, 0o700, 0o600]);

  chmodSync(dir, 0o755); // as the usual umask made them before this version
  chmodSync(join(dir, 'library.db'), 0o644);
  assert.equal(runCli(dir, [exported(), '--yes']).status, 0);
  assert.deepEqual([mode(dir), mode(join(dir, 'library.db'))], [0o700, 0o600]);
});

test('the prompt commits on y and discards on anything else', () => {
  const dir = tempDir();
  const file = exported();
  const declined = runCli(dir, [file], 'n\n');
  assert.equal(declined.status, 0, declined.err);
  assert.match(declined.out, /Commit\? \[y\/N\] /);
  assert.match(declined.out, /Nothing was imported\./);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 0);
  assert.equal(scalar(dir, "SELECT count(*) AS n FROM imports WHERE status = 'discarded'"), 1);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM import_items'), 0);

  const silent = runCli(dir, [file], ''); // input closed without an answer
  assert.equal(silent.status, 0, silent.err);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 0);

  const accepted = runCli(dir, [file], 'y\n');
  assert.equal(accepted.status, 0, accepted.err);
  assert.match(accepted.out, /added 3 /);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 3);
});

test('a file that is not an export is reported and leaves nothing behind', () => {
  const dir = tempDir();
  for (const [name, message] of [
    ['not_saved_posts.json', 'No saved posts found in this file'],
    ['truncated.json', 'The file is not valid JSON'],
  ]) {
    const run = runCli(dir, [fixture(name), '--yes']);
    assert.equal(run.status, 1, name);
    assert.match(run.err, new RegExp(`^error: ${message}`, 'm'));
    assert.doesNotMatch(run.out, /added/);
  }
  const missing = runCli(dir, [join(dir, 'nope.json'), '--yes']);
  assert.equal(missing.status, 1);
  assert.match(missing.err, /^error: ENOENT/m);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM imports'), 0);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 0);
});

const REPLACED = ' — another import or a server start replaced it; run the import again.';

/** Starts the CLI on a three-post export and resolves once it waits for the answer to "Commit? [y/N]". */
async function cliAtPrompt(dir: string) {
  const cli = spawn(process.execPath, [CLI, exported()], { env: { ...process.env, IGD_DATA_DIR: dir } });
  let out = '';
  let err = '';
  cli.stderr.on('data', (chunk) => (err += chunk));
  const exited = new Promise<number | null>((resolve) => cli.on('close', resolve));
  await new Promise<void>((resolve) =>
    cli.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('Commit? [y/N]')) resolve();
    }),
  );
  return { answer: (text: string) => cli.stdin.end(text), exited, stderr: () => err };
}

// Another process (a server that just started, say) settles the staged import before the answer comes.
const settleMeanwhile = {
  discarded: (dir: string) => {
    const db = openDatabase(join(dir, 'library.db'));
    discardImport(db, 1);
    db.close();
  },
  committed: (dir: string) => {
    const db = openDatabase(join(dir, 'library.db'));
    commitImport(db, 1, { backupsDir: join(dir, 'backups') });
    db.close();
  },
};

for (const [status, settle, posts] of [
  ['discarded', settleMeanwhile.discarded, 0],
  ['committed', settleMeanwhile.committed, 3],
] as const)
  test(`an import ${status} by someone else while the CLI waits is reported plainly, without a stack trace`, async () => {
    const dir = tempDir();
    const cli = await cliAtPrompt(dir);
    settle(dir);
    cli.answer('y\n');

    assert.equal(await cli.exited, 1);
    assert.equal(cli.stderr(), `error: Import 1 is ${status}, not staged${REPLACED}\n`);
    assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), posts);
  });

test('the replaced-it suffix goes only on conflicts where the import is no longer staged', () => {
  const notStaged = new ConflictError('Import 1 is discarded, not staged');
  assert.equal(conflictMessage(notStaged, 'discarded'), `${notStaged.message}${REPLACED}`);
  assert.equal(conflictMessage(notStaged, 'committed'), `${notStaged.message}${REPLACED}`);
  // Staging stopped before it handed back an id: the only conflict it raises is a discard while reading.
  const whileReading = new ConflictError('Import 2 was discarded while it was being read');
  assert.equal(conflictMessage(whileReading, undefined), `${whileReading.message}${REPLACED}`);
  // Still staged: whatever went wrong, someone replacing the import is not it.
  const changed = new ConflictError('The library changed while this import was being committed. Try again.');
  assert.equal(conflictMessage(changed, 'staged'), changed.message);
});

test('old backups that cannot be deleted are a warning on stderr, not a failed import', () => {
  const dir = tempDir();
  const backups = join(dir, 'backups');
  mkdirSync(backups);
  // Ten older backups, the oldest of them a folder with something in it, which cannot be deleted like a file.
  for (let i = 1; i <= 10; i++) {
    const name = join(backups, `library-202001${String(i).padStart(2, '0')}-000000-import.db`);
    if (i > 1) writeFileSync(name, '');
    else {
      mkdirSync(name);
      writeFileSync(join(name, 'inside'), '');
    }
  }
  const run = runCli(dir, [exported(), '--yes']);
  assert.equal(run.status, 0, run.err);
  assert.match(run.out, /added 3 · marked removed 0 · restored 0\n/);
  assert.match(run.err, /^warning: the import is done, but old backups could not be deleted: .+\n$/);
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 3);
});

test('bad usage exits with a usage message', () => {
  const dir = tempDir();
  const none = runCli(dir, []);
  assert.equal(none.status, 2);
  assert.match(none.err, /Usage: npm run import/);
  const unknown = runCli(dir, ['--nope', exported()]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /Usage: npm run import/);
  assert.equal(existsSync(join(dir, 'library.db')), false);
});

const BUSY = 'error: the dashboard server is running on this library; stop it, then run the import again.\n';

/** A library at schema v1 holding the six seed posts, as an older version of the app left it. */
function oldLibrary(): string {
  const dir = tempDir();
  const db = openDatabase(join(dir, 'library.db'));
  migrate(db, undefined, MIGRATIONS.slice(0, 1));
  seedLibrary(db);
  db.close();
  return dir;
}

const userVersion = (dir: string) => scalar(dir, 'SELECT user_version AS n FROM pragma_user_version');
// The test process is alive for as long as the CLI runs, which is all a running server has to be.
const startServerLock = (dir: string) =>
  writeFileSync(join(dir, 'server.lock'), JSON.stringify({ pid: process.pid, startedAt: 1 }));

test('a pending migration while a server runs on the library stops before touching it', () => {
  const dir = oldLibrary();
  startServerLock(dir);
  const run = runCli(dir, [exported(), '--yes']);
  assert.equal(run.status, 1);
  assert.equal(run.err, BUSY);
  assert.doesNotMatch(run.out, /Reading/);
  assert.equal(userVersion(dir), 1);
  assert.equal(existsSync(join(dir, 'backups')), false, 'no migration backup was taken');
  assert.equal(JSON.parse(readFileSync(join(dir, 'server.lock'), 'utf8')).pid, process.pid, "the server's lock stays");
});

test("a lock file another macOS user's process holds stops the import too, and says the file may go if no dashboard runs", () => {
  // pid 1 is root's, which this user may not signal: no dashboard on this user's library (A16a).
  const dir = oldLibrary();
  const lock = join(dir, 'server.lock');
  writeFileSync(lock, JSON.stringify({ pid: 1, startedAt: 1 }));
  const run = runCli(dir, [exported(), '--yes']);
  assert.equal(run.status, 1);
  assert.equal(run.err, `error: Another process holds ${lock}. If no dashboard is running, delete that file and try again.\n`);
  assert.equal(userVersion(dir), 1);
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, 1, 'the lock file stays');
});

test('a pending migration runs under the lock, which is released before the import goes on', () => {
  const dir = oldLibrary();
  const run = runCli(dir, [exported(), '--yes']);
  assert.equal(run.status, 0, run.err);
  assert.equal(userVersion(dir), MIGRATIONS.length);
  assert.equal(existsSync(join(dir, 'server.lock')), false);
  assert.ok(readdirSync(join(dir, 'backups')).some((name) => name.endsWith('-migration.db')));
  assert.equal(scalar(dir, 'SELECT count(*) AS n FROM posts'), 9);
});

test('with nothing to migrate the CLI does not look at the lock', () => {
  const dir = tempDir();
  assert.equal(runCli(dir, [exported(), '--yes']).status, 0);
  startServerLock(dir);
  const run = runCli(dir, [exported(), '--yes']);
  assert.equal(run.status, 0, run.err);
  assert.match(run.out, /new 0 · already 3/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'server.lock'), 'utf8')).pid, process.pid);
});
