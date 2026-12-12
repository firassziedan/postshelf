import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrations.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import { localName, phoneBanner, SYSTEM_NETWORK } from '../src/lan.ts';
import { LOCK_PASSWORD, lockLibrary, makeParsedPost, tempDir, until } from './helpers.ts';
import { connectFakeExtension } from './support/fakeExtension.ts';
import type { RefusedError } from './support/fakeExtension.ts';

const MAIN = new URL('../src/main.ts', import.meta.url).pathname;
const STARTUP_TIMEOUT_MS = 15_000;
// A server that should have refused to start but did runs on forever: fail such a test instead of hanging.
const WAITS_FOR_EXIT = { timeout: 30_000 };

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

interface Server {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

/**
 * Starts `server/src/main.ts` on this data dir and port, its media folder `media/` inside the data dir unless
 * `mediaDir` says otherwise (never the repo's own), with `env` on top; stopped (SIGTERM) when the test ends.
 */
function start(t: TestContext, dataDir: string, port: number, mediaDir = join(dataDir, 'media'), env: NodeJS.ProcessEnv = {}): Server {
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, IGD_DATA_DIR: dataDir, IGD_MEDIA_DIR: mediaDir, IGD_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  child.stdout.on('data', (chunk) => (text += chunk));
  child.stderr.on('data', (chunk) => (text += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
  });
  return { child, output: () => text, exited };
}

/** Resolves once the server printed its banner (it is listening and has done its startup cleanup). */
const listening = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no banner: ${server.output()}`)), STARTUP_TIMEOUT_MS);
    const check = () => {
      if (!server.output().includes('PostShelf on')) return;
      clearTimeout(timer);
      server.child.stdout?.off('data', check);
      resolve();
    };
    server.child.stdout?.on('data', check);
    server.exited.then(() => reject(new Error(`exited early: ${server.output()}`)));
    check();
  });

const lockFile = (dataDir: string) => join(dataDir, 'server.lock');
const lockHolder = (dataDir: string) => (JSON.parse(readFileSync(lockFile(dataDir), 'utf8')) as { pid: number }).pid;

function openLibrary(dataDir: string) {
  const db = openDatabase(join(dataDir, 'library.db'));
  migrate(db);
  return db;
}

const addStaging = (dataDir: string, status: string) => {
  const db = openLibrary(dataDir);
  try {
    const id = Number(
      db
        .prepare("INSERT INTO imports (filenames, status, started_at) VALUES ('[\"x.json\"]', ?, 1)")
        .run(status).lastInsertRowid,
    );
    db.prepare("INSERT INTO import_items (import_id, shortcode, saved_at, payload) VALUES (?, 'A', 1, '{}')").run(id);
    return id;
  } finally {
    db.close();
  }
};

const importState = (dataDir: string, id: number) => {
  const db = openLibrary(dataDir);
  try {
    return {
      status: (db.prepare('SELECT status FROM imports WHERE id = ?').get(id) as { status: string }).status,
      items: Number((db.prepare('SELECT count(*) AS n FROM import_items WHERE import_id = ?').get(id) as { n: number }).n),
    };
  } finally {
    db.close();
  }
};

test('starting the server clears leftover uploads, abandoned imports and an interrupted migration backup', async (t) => {
  const dataDir = tempDir();
  const uploads = join(dataDir, 'imports');
  mkdirSync(uploads);
  writeFileSync(join(uploads, '1792000000000-0-saved_posts.json'), '[');
  const crashed = addStaging(dataDir, 'staging');
  const backups = join(dataDir, 'backups');
  mkdirSync(backups);
  const kept = ['library-20261026-115959-migration.db', 'notes.txt'];
  for (const name of [...kept, 'library-20261026-120000-migration.db.partial']) writeFileSync(join(backups, name), 'x');

  const server = start(t, dataDir, await freePort());
  await listening(server);

  assert.deepEqual(readdirSync(uploads), []);
  assert.deepEqual(importState(dataDir, crashed), { status: 'discarded', items: 0 });
  assert.deepEqual(readdirSync(backups).sort(), kept);
});

const mode = (path: string) => statSync(path).mode & 0o777;

/** Lists a finished download of `<owner>/<code>` in the library, as the download queue does. */
function addDownload(dataDir: string, owner: string, code: string): void {
  const db = openLibrary(dataDir);
  try {
    const id = insertParsedPost(db, makeParsedPost({ shortcode: code, ownerUsername: owner }), { importId: null, source: 'export' });
    db.prepare("UPDATE posts SET download_state = 'done', download_dir = ? WHERE id = ?").run(`${owner}/${code}`, id);
  } finally {
    db.close();
  }
}

/** Whether the server recorded that it made the files from before this version this user's alone. */
function tightenedOnce(dataDir: string): boolean {
  const db = openDatabase(join(dataDir, 'library.db'));
  try {
    return db.prepare("SELECT 1 FROM settings WHERE key = 'files.ownerOnly'").get() !== undefined;
  } finally {
    db.close();
  }
}

test("the library's files are this macOS user's alone: a new library, and one from before", async (t) => {
  // A first start: the server makes the data dir and the database itself.
  const fresh = join(tempDir(), 'library');
  const first = start(t, fresh, await freePort());
  await listening(first);
  assert.equal(mode(fresh), 0o700);
  for (const name of ['library.db', 'library.db-wal', 'library.db-shm', 'server.lock'])
    assert.equal(mode(join(fresh, name)), 0o600, name);

  // A library from before this version, made under the usual umask: every folder 0755, every file 0644.
  const dataDir = tempDir();
  openLibrary(dataDir).close();
  addDownload(dataDir, 'chef_ali', 'P1');
  const mediaDir = join(tempDir(), 'media');
  const files = ['library.db', 'thumbs/P1.jpg', 'backups/library-20261026-120000-migration.db'].map((name) => join(dataDir, name));
  files.push(join(mediaDir, 'chef_ali', 'P1', '01.mp4'), join(mediaDir, 'chef_ali', 'P1', 'post.json'));
  for (const file of files) {
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) writeFileSync(file, 'x');
    chmodSync(file, 0o644);
  }
  const dirs = [dataDir, join(dataDir, 'thumbs'), join(dataDir, 'backups'), join(mediaDir, 'chef_ali'), join(mediaDir, 'chef_ali', 'P1')];
  for (const dir of [...dirs, mediaDir]) chmodSync(dir, 0o755);

  const server = start(t, dataDir, await freePort(), mediaDir);
  await listening(server);
  // The data dir's top before the server listens; the rest (thumbnails, backups, downloads) once it does.
  await until(() => tightenedOnce(dataDir), 10_000);
  for (const dir of dirs) assert.equal(mode(dir), 0o700, dir);
  for (const file of files) assert.equal(mode(file), 0o600, file);
  assert.equal(mode(mediaDir), 0o755, 'a media folder named by IGD_MEDIA_DIR is the user\'s: its own mode stays');
});

test('a media folder the user named keeps everything but the library\'s own download folders as it was', async (t) => {
  // IGD_MEDIA_DIR may name a folder that holds other things too: a shared one, say, or a disk's root.
  const dataDir = tempDir();
  openLibrary(dataDir).close();
  addDownload(dataDir, 'chef_ali', 'P1');
  const mediaDir = tempDir();
  const others: Record<string, number> = { '': 0o755, shared: 0o755, 'readme.txt': 0o644, DropBox: 0o733, Family: 0o755, 'Family/Photos': 0o755, 'Family/Photos/a.jpg': 0o644 };
  const library: Record<string, number> = { chef_ali: 0o700, 'chef_ali/P1': 0o700, 'chef_ali/P1/01.mp4': 0o600, 'chef_ali/P1/post.json': 0o600 };
  for (const path of [...Object.keys(others), ...Object.keys(library)].filter((p) => p !== '')) {
    const full = join(mediaDir, path);
    if (path.includes('.')) {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, 'x');
    } else mkdirSync(full, { recursive: true });
  }
  for (const path of [...Object.keys(others), ...Object.keys(library)]) chmodSync(join(mediaDir, path), others[path] ?? (path.includes('.') ? 0o644 : 0o755));

  const server = start(t, dataDir, await freePort(), mediaDir);
  await listening(server);
  // Recorded only once the whole pass is through: before that, a file may still be on its way to 0600.
  await until(() => tightenedOnce(dataDir), 10_000);
  for (const [path, before] of Object.entries(others)) assert.equal(mode(join(mediaDir, path)), before, path || 'the media folder');
  for (const [path, after] of Object.entries(library)) assert.equal(mode(join(mediaDir, path)), after, path);
});

test('a second server on the same data dir leaves the running one alone: its uploads and imports', WAITS_FOR_EXIT, async (t) => {
  const dataDir = tempDir();
  const port = await freePort();
  const first = start(t, dataDir, port);
  await listening(first);

  // An upload and an import in flight on the first server.
  const uploads = join(dataDir, 'imports');
  mkdirSync(uploads, { recursive: true });
  const inFlight = join(uploads, '1792000000000-0-saved_posts.json');
  writeFileSync(inFlight, '[');
  const staging = addStaging(dataDir, 'staging');

  const second = start(t, dataDir, port);
  assert.equal(await second.exited, 1);
  assert.match(second.output(), /Another dashboard server \(pid \d+\) is using /);
  assert.equal(second.output().includes('PostShelf on'), false);

  assert.equal(existsSync(inFlight), true);
  assert.deepEqual(importState(dataDir, staging), { status: 'staging', items: 1 });
  assert.equal(lockHolder(dataDir), first.child.pid, 'the refused server leaves the first one\'s lock alone');
});

test('a second server on the same data dir refuses before migrating', WAITS_FOR_EXIT, async (t) => {
  const dataDir = tempDir();
  const portA = await freePort();
  const first = start(t, dataDir, portA);
  await listening(first);

  // Make the library look one version behind, as if it still needed migrating: a second server that got as far
  // as migrating would take a backup first, and that file is what this test watches for.
  const db = openDatabase(join(dataDir, 'library.db'));
  db.exec('PRAGMA user_version = 1');
  db.close();
  const backups = () => (existsSync(join(dataDir, 'backups')) ? readdirSync(join(dataDir, 'backups')) : []);
  const before = backups();

  const second = start(t, dataDir, await freePort());
  assert.equal(await second.exited, 1);
  assert.match(second.output(), /Another dashboard server/);
  assert.deepEqual(backups(), before);

  const health = await fetch(`http://127.0.0.1:${portA}/api/health`);
  assert.deepEqual(await health.json(), { ok: true });
});

test("a lock file another macOS user's process holds: the server says the file may go if no dashboard runs, and starts nothing", WAITS_FOR_EXIT, async (t) => {
  // pid 1 is root's, which this user may not signal: no dashboard on this user's library, most likely a file left
  // behind (A16a). The server refuses before it opens the database or the port.
  const dataDir = tempDir();
  writeFileSync(lockFile(dataDir), JSON.stringify({ pid: 1, startedAt: 1 }));
  const server = start(t, dataDir, await freePort());
  assert.equal(await server.exited, 1);
  assert.equal(
    server.output(),
    `error: Another process holds ${lockFile(dataDir)}. If no dashboard is running, delete that file and try again.\n`,
  );
  assert.equal(lockHolder(dataDir), 1, 'the lock file stays');
  assert.equal(existsSync(join(dataDir, 'library.db')), false);
});

test('a server that cannot listen releases its own lock on the way out and leaves the running one alone', WAITS_FOR_EXIT, async (t) => {
  const port = await freePort();
  const first = start(t, tempDir(), port);
  await listening(first);

  const dataDir = tempDir();
  const second = start(t, dataDir, port);
  assert.equal(await second.exited, 1);
  assert.match(second.output(), /cannot listen on 127\.0\.0\.1:\d+/);
  assert.equal(second.output().includes('PostShelf on'), false);
  assert.equal(existsSync(lockFile(dataDir)), false);

  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(health.status, 200);
});

test('a start that fails before listening releases the lock', WAITS_FOR_EXIT, async (t) => {
  const dataDir = tempDir();
  const db = openDatabase(join(dataDir, 'library.db'));
  db.exec('PRAGMA user_version = 999'); // written by a newer app: migrate refuses it
  db.close();

  const server = start(t, dataDir, await freePort());
  assert.equal(await server.exited, 1);
  assert.match(server.output(), /newer than this app supports/);
  assert.equal(existsSync(lockFile(dataDir)), false);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  test(`the lock is held while the server runs and released on ${signal}`, WAITS_FOR_EXIT, async (t) => {
    const dataDir = tempDir();
    const server = start(t, dataDir, await freePort());
    await listening(server);
    assert.equal(lockHolder(dataDir), server.child.pid);

    server.child.kill(signal);
    assert.equal(await server.exited, 0);
    assert.equal(existsSync(lockFile(dataDir)), false);
  });

test('a running server pairs the bridge, closes its socket on SIGTERM, and never prints the pairing code', WAITS_FOR_EXIT, async (t) => {
  const port = await freePort();
  const server = start(t, tempDir(), port);
  await listening(server);
  const { code } = (await (await fetch(`http://127.0.0.1:${port}/api/instagram/pairing`)).json()) as { code: string };
  const respond = () => ({ status: 200, finalUrl: '', redirected: false, contentType: 'application/json', body: '{}' });

  const refused = await connectFakeExtension({ port, token: 'not-the-code', respond }).catch((err: RefusedError) => err);
  assert.equal((refused as RefusedError).status, 403);
  const fake = await connectFakeExtension({ port, token: code, respond });
  fake.send({ type: 'result', id: 'unknown', response: { status: 1000 }, igUserId: code }); // unreadable, ignored
  fake.send(`{"type":"hello","token":"${code}"`);

  server.child.kill('SIGTERM');
  assert.equal(await server.exited, 0);
  await fake.closed;
  assert.equal(server.output().includes(code), false);
  assert.equal(server.output().includes('not-the-code'), false);
});

/**
 * A request to `host:port` (an IPv6 address bare, as `node:http` takes it) with the Host header of this computer's own
 * browser, `127.0.0.1:<port>`: its status and JSON body.
 */
const ask = (host: string, port: number, path: string, body?: object) =>
  new Promise<{ status: number; json: unknown }>((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}`, 'x-requested-by': 'postshelf' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const req = httpRequest({ host, port, path, method: body === undefined ? 'GET' : 'POST', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

test('with IGD_LAN=1 the server listens on every interface and prints the addresses to open on a phone', WAITS_FOR_EXIT, async (t) => {
  const port = await freePort();
  const server = start(t, tempDir(), port, undefined, { IGD_LAN: '1' });
  await listening(server);
  const lines = phoneBanner(port, await localName(SYSTEM_NETWORK), networkInterfaces(), false);
  await until(() => server.output().includes(lines.at(-1) as string), 5000);
  assert.ok(server.output().includes(`PostShelf on http://127.0.0.1:${port}\n${lines.join('\n')}\n`), server.output());
  assert.equal(server.output().includes('The password lock is on'), false, 'the lock is off in a new library');
  // Listening on :: takes IPv4 and IPv6 both: this computer's own browser keeps using 127.0.0.1, and ::1 answers too.
  assert.deepEqual(await ask('127.0.0.1', port, '/api/health'), { status: 200, json: { ok: true } });
  assert.deepEqual(await ask('::1', port, '/api/health'), { status: 200, json: { ok: true } });
  // IPv4 loopback as :: sees it is this computer: a login gets as far as the lock (off here), not ONLY_ON_THIS_MAC.
  const login = await ask('127.0.0.1', port, '/api/auth/login', { password: LOCK_PASSWORD });
  assert.deepEqual(login, { status: 409, json: { error: 'The password lock is off.', code: 'NOT_ENABLED' } });
  server.child.kill('SIGTERM');
  assert.equal(await server.exited, 0);
});

test('with IGD_LAN=1 and the lock on, the server says that only this computer can open the dashboard', WAITS_FOR_EXIT, async (t) => {
  const dataDir = tempDir();
  const db = openLibrary(dataDir);
  await lockLibrary(db);
  db.close();
  const port = await freePort();
  const server = start(t, dataDir, port, undefined, { IGD_LAN: '1' });
  await listening(server);
  const lines = phoneBanner(port, await localName(SYSTEM_NETWORK), networkInterfaces(), true);
  assert.equal(lines.at(-1), 'The password lock is on, so only this computer can open the dashboard.');
  await until(() => server.output().includes(lines.at(-1) as string), 5000);
  assert.ok(server.output().includes(`PostShelf on http://127.0.0.1:${port}\n${lines.join('\n')}\n`), server.output());
});

test("with IGD_LAN=1 the server does not start while another process holds this computer's 127.0.0.1 port", WAITS_FOR_EXIT, async (t) => {
  // macOS would let the server listen on :: all the same, and the banner's address would reach the other process.
  const holder = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once('error', reject);
    holder.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>((resolve) => holder.close(() => resolve())));
  const { port } = holder.address() as AddressInfo;
  const dataDir = tempDir();
  const server = start(t, dataDir, port, undefined, { IGD_LAN: '1' });
  assert.equal(await server.exited, 1);
  assert.match(server.output(), new RegExp(`^error: cannot listen on \\[::\\]:${port}: .*EADDRINUSE.* 127\\.0\\.0\\.1:${port}$`, 'm'));
  assert.equal(server.output().includes('PostShelf on'), false);
  assert.equal(existsSync(lockFile(dataDir)), false);
});
