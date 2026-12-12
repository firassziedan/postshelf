import { argon2, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { LOCK_AFTER } from '../../shared/auth.ts';
import type { PostKind } from '../../shared/types.ts';
import type { FileVaultState } from '../src/auth/fileVault.ts';
import { hashPassword } from '../src/auth/hash.ts';
import { createAuthService } from '../src/auth/service.ts';
import { passkeyOrigins } from '../src/auth/webauthn.ts';
import type { AuthService } from '../src/auth/service.ts';
import { hashToken, insertSession, newToken } from '../src/auth/sessions.ts';
import { loadConfig } from '../src/config.ts';
import type { AppConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrations.ts';
import { createDownloadQueue } from '../src/downloads/queue.ts';
import type { DownloadQueue, DownloadQueueDeps } from '../src/downloads/queue.ts';
import { buildApp } from '../src/http/app.ts';
import { SESSION_COOKIE } from '../src/http/authGuard.ts';
import { insertParsedPost } from '../src/import/importer.ts';
import type { ParsedPost } from '../src/import/parseExport.ts';
import { systemClock } from '../src/instagram/clock.ts';
import type { Clock } from '../src/instagram/clock.ts';
import { createInstagramService } from '../src/instagram/service.ts';
import type { InstagramService } from '../src/instagram/service.ts';
import type { NetworkInfo } from '../src/lan.ts';

/** A fresh in-memory database with the full schema applied. */
export function createTestDb(): Database {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

const tempDirs: string[] = [];

/** A new empty temp directory, removed when the test process exits. */
export function tempDir(): string {
  if (tempDirs.length === 0)
    process.once('exit', () => {
      for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    });
  const dir = mkdtempSync(join(tmpdir(), 'igd-test-'));
  tempDirs.push(dir);
  return dir;
}

export interface ExportItem {
  code: string;
  savedAt: number;
  caption?: string;
  owner?: string;
  tags?: string[];
}

/** Writes an Instagram saved_posts export (label_values dialect) to a temp file and returns its path. */
export function writeExport(items: ExportItem[]): string {
  const url = (code: string) => `https://www.instagram.com/p/${code}/`;
  const group = (title: string, dict: unknown[]) => ({ dict, title });
  const row = (...entries: { label: string; value: string }[]) => ({ dict: entries, title: '' });
  const exported = items.map(({ code, savedAt, caption = '', owner = '', tags = [] }) => ({
    timestamp: savedAt,
    media: [],
    label_values: [
      { label: 'URL', value: url(code), href: url(code) },
      { label: 'Caption', value: caption },
      { label: 'Title', value: '' },
      group(
        'Hashtags',
        tags.map((tag) => row({ label: 'Name', value: tag })),
      ),
      group('Owner', [
        row(
          { label: 'URL', value: '' },
          { label: 'Name', value: owner },
          { label: 'Username', value: owner },
        ),
      ]),
      group('Brand partner', []),
    ],
    fbid: `fbid-${code}`,
  }));
  const path = join(tempDir(), 'saved_posts.json');
  writeFileSync(path, JSON.stringify(exported));
  return path;
}

const URL_SEGMENTS = { reel: 'reel', post: 'p', tv: 'tv' } as const;

/** A ParsedPost with sensible defaults (an uncaptioned reel saved at 0); any field can be overridden. */
export function makeParsedPost(overrides: Partial<ParsedPost> & { shortcode: string }): ParsedPost {
  const { shortcode, kind = 'reel' } = overrides;
  return {
    shortcodeRaw: shortcode,
    url: `https://www.instagram.com/${URL_SEGMENTS[kind]}/${shortcode}/`,
    kind,
    caption: '',
    ownerUsername: null,
    ownerName: null,
    ownerUrl: null,
    hashtags: [],
    brandPartners: [],
    fbid: null,
    savedAt: 0,
    raw: {},
    ...overrides,
  };
}

/**
 * Seeds six posts (shortcodes P1..P6, saved at 100..600), two labels and one folder:
 * P4 is watched, P5 is removed, label L is on P1+P2, L2 on P2, and folder F holds P3.
 */
export function seedLibrary(db: Database) {
  const add = (
    shortcode: string,
    kind: PostKind,
    savedAt: number,
    owner: string | null,
    caption: string,
    hashtags: string[] = [],
  ) =>
    insertParsedPost(
      db,
      makeParsedPost({
        shortcode,
        kind,
        savedAt,
        ownerUsername: owner,
        ownerName: owner,
        caption,
        hashtags,
      }),
      { importId: null, source: 'export' },
    );
  const p1 = add('P1', 'reel', 100, 'cairo_archive_demo', 'صور نادرة من القاهرة', ['cairo']);
  const p2 = add('P2', 'post', 200, 'chef_ali', 'وصفة الطَّبْخ السهلة', ['food', 'طبخ']);
  const p3 = add('P3', 'tv', 300, 'seademo', 'Plans vs. Reality 😂 #sea', ['sea']);
  const p4 = add('P4', 'reel', 400, 'aya.reads', 'رسالة اليوم: لا تستسلم');
  const p5 = add('P5', 'reel', 500, 'chef_ali', 'Pasta night (c++ "quoted")');
  const p6 = add('P6', 'post', 600, null, '');

  db.prepare('UPDATE posts SET watched_at = 1000 WHERE id = ?').run(p4);
  db.prepare('UPDATE posts SET removed_at = 1000 WHERE id = ?').run(p5);
  const addLabel = db.prepare('INSERT INTO labels (name, color, created_at) VALUES (?, ?, 0)');
  const L = Number(addLabel.run('Recipes', '#ef4444').lastInsertRowid);
  const L2 = Number(addLabel.run('Travel', '#3b82f6').lastInsertRowid);
  const label = db.prepare('INSERT INTO post_labels (post_id, label_id) VALUES (?, ?)');
  for (const [post, id] of [
    [p1, L],
    [p2, L],
    [p2, L2],
  ])
    label.run(post, id);
  const F = Number(
    db
      .prepare("INSERT INTO folders (name, position, created_at) VALUES ('Watch later', 0, 0)")
      .run().lastInsertRowid,
  );
  db.prepare('INSERT INTO folder_posts (folder_id, post_id, added_at) VALUES (?, ?, 0)').run(F, p3);
  return { p1, p2, p3, p4, p5, p6, L, L2, F };
}

/**
 * Bulk-inserts `count` posts in one transaction for performance tests: saved_at = 10 * n (n = 1..count),
 * every 10th post watched, every 50th removed, half the captions containing "the", 500 owners.
 * The search indexes are rebuilt once at the end instead of row by row, which is several times faster.
 */
export function seedBulk(db: Database, count: number): void {
  const insertTrigger = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'posts_fts_ai'")
    .get() as { sql: string };
  const insert = db.prepare(
    `INSERT INTO posts (shortcode, shortcode_raw, url, kind, caption, owner_username, owner_name,
                        saved_at, watched_at, removed_at, search_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const kinds: PostKind[] = ['reel', 'post', 'tv'];
  db.exec('DROP TRIGGER posts_fts_ai');
  db.exec('BEGIN');
  for (let n = 1; n <= count; n++) {
    const code = `B${n}`;
    const owner = `owner_${n % 500}`;
    const caption = `${n % 2 === 0 ? 'the' : 'a'} saved post number ${n} about cooking and travel`;
    insert.run(
      code,
      code,
      `https://www.instagram.com/p/${code}/`,
      kinds[n % 3],
      caption,
      owner,
      owner,
      n * 10,
      n % 10 === 0 ? 1_000 : null,
      n % 50 === 1 ? 1_000 : null,
      `${caption}\n${owner}\n${owner}\n\n`,
    );
  }
  db.exec('COMMIT');
  db.exec(insertTrigger.sql);
  db.exec("INSERT INTO posts_fts_words(posts_fts_words) VALUES ('rebuild')");
  db.exec("INSERT INTO posts_fts_tri(posts_fts_tri) VALUES ('rebuild')");
}

/** A disk with 100 GiB free, the download queue's default in tests: nothing depends on this computer's own disk. */
export const plentyOfSpace = async () => ({ bavail: (100n * 1024n ** 3n) / 4096n, bsize: 4096n });

export type TestAppOptions = {
  config?: Partial<AppConfig>;
  maxUploadBytes?: number;
  /** The Instagram service's clock (the real one by default). */
  clock?: Clock;
  /** The port the config names (4317 by default); the Host check accepts only this one. */
  port?: number;
  keepAliveMs?: number;
  /**
   * The download queue's free-space reading (`plentyOfSpace` by default) and idle timeout, and whether it starts, as a
   * server start starts it (not by default: then nothing is ever downloaded).
   */
  downloads?: Partial<Pick<DownloadQueueDeps, 'statfs' | 'idleMs'>> & { start?: boolean };
  /** FileVault's reading for the password lock's status (none by default: the status then says nothing about it). */
  fileVault?: () => Promise<FileVaultState>;
  /** How often open event streams are checked against their sessions (30 s by default). */
  sessionSweepMs?: number;
  /** This computer's network addresses and name, for phone access (`config.lan`); the real ones by default. */
  network?: NetworkInfo;
  /** Called with every route as it is registered. */
  onRoute?: (route: RouteOptions) => void;
  /** Called with the password lock before the app is built over it, so that a test can watch what the app asks of it. */
  watchAuth?: (auth: AuthService) => void;
};

/**
 * The whole app over a fresh in-memory database, with its data and media directories in a new temp dir (port 4317
 * unless `port` says otherwise, no built web app unless `config.webDistDir` does), its Instagram service, its
 * download queue and its password lock (off, on the same clock). The caller closes `app`, which closes the service and
 * the queue too.
 */
export async function buildTestApp(opts: TestAppOptions = {}): Promise<{
  app: FastifyInstance;
  db: Database;
  config: AppConfig;
  instagram: InstagramService;
  downloads: DownloadQueue;
  auth: AuthService;
}> {
  const dataDir = tempDir();
  const config: AppConfig = {
    ...loadConfig({ IGD_DATA_DIR: dataDir, IGD_PORT: String(opts.port ?? 4317) }),
    webDistDir: join(dataDir, 'web-dist'),
    // Never the repo's own media/: a test that downloads writes into its temp dir.
    mediaDir: join(dataDir, 'media'),
    mediaDirIsDefault: false,
    ...opts.config,
  };
  const db = createTestDb();
  const instagram = createInstagramService({ db, config, clock: opts.clock });
  const { statfs = plentyOfSpace, idleMs, start = false } = opts.downloads ?? {};
  const downloads = createDownloadQueue({ db, config, svc: instagram, clock: opts.clock, statfs, idleMs });
  const auth = createAuthService({
    db,
    clock: opts.clock ?? systemClock,
    fileVault: opts.fileVault,
    passkeyOrigins: passkeyOrigins(config.allowedOrigins),
  });
  opts.watchAuth?.(auth);
  const app = await buildApp({
    db,
    config,
    instagram,
    downloads,
    auth,
    maxUploadBytes: opts.maxUploadBytes,
    keepAliveMs: opts.keepAliveMs,
    sessionSweepMs: opts.sessionSweepMs,
    network: opts.network,
    onRoute: opts.onRoute,
  });
  if (start) downloads.start();
  return { app, db, config, instagram, downloads, auth };
}

/** The password `lockLibrary` turns the lock on with. */
export const LOCK_PASSWORD = 'correct horse battery staple';
let lockHash: Promise<string> | undefined;

/**
 * A live session made directly in the database (no password asked), created at `now` (epoch ms, now by default): its
 * token, and the `cookie` header that carries it.
 */
export function openSession(db: Database, now = Date.now()): { token: string; cookie: string } {
  const token = newToken();
  insertSession(db, hashToken(token), now, LOCK_AFTER['30m'].absoluteMs);
  return { token, cookie: `${SESSION_COOKIE}=${token}` };
}

/**
 * Turns the password lock on in `db` with LOCK_PASSWORD, hashed once per test process (Argon2 is slow on purpose), and
 * opens a session as `openSession` does.
 */
export async function lockLibrary(db: Database, now = Date.now()): Promise<{ token: string; cookie: string }> {
  lockHash ??= hashPassword(LOCK_PASSWORD);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('auth.passwordHash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(await lockHash);
  return openSession(db, now);
}

/** A port on 127.0.0.1 that was free a moment ago. */
export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/**
 * `buildTestApp` listening on a free port of 127.0.0.1, with the config naming that port; closed when the test ends.
 * A socket left open would keep the close (and the test process) waiting forever, so after 5 s every socket is
 * destroyed and the test fails instead.
 */
export async function serveTestApp(t: TestContext, opts: Omit<TestAppOptions, 'port'> = {}) {
  const port = await freePort();
  const ctx = await buildTestApp({ ...opts, port });
  const sockets = new Set<Socket>();
  ctx.app.server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  t.after(async () => {
    const closing = ctx.app.close();
    const stuck = new Promise<boolean>((resolve) => setTimeout(resolve, 5000, true).unref());
    if (!(await Promise.race([closing.then(() => false), stuck]))) return;
    for (const socket of sockets) socket.destroy();
    await closing;
    throw new Error('app.close() waited on a socket that was left open');
  });
  await ctx.app.listen({ host: '127.0.0.1', port });
  return { ...ctx, port };
}

/** Waits (in real time) until `condition` holds, failing after `timeoutMs`: for answers that cross a real socket. */
export async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** A multipart/form-data body (files in the field "files") and its content-type header, for `app.inject`. */
export async function multipartUpload(
  files: { name: string; content: string }[],
  fields: Record<string, string> = {},
): Promise<{ payload: Buffer; contentType: string }> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const { name, content } of files) form.append('files', new Blob([content]), name);
  const response = new Response(form);
  return {
    payload: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') as string,
  };
}

/** Unpadded standard base64, as a PHC string writes it. */
export const b64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');

/** A PHC string made here with node:crypto, independently of hash.ts. */
export async function phcWith(
  password: string,
  { m, t, p, tagLength = 32 }: { m: number; t: number; p: number; tagLength?: number },
): Promise<string> {
  const salt = randomBytes(16);
  const message = Buffer.from(password.normalize('NFKC'), 'utf8');
  const key = await new Promise<Buffer>((resolve, reject) =>
    argon2('argon2id', { message, nonce: salt, memory: m, passes: t, parallelism: p, tagLength }, (err, derived) =>
      err ? reject(err) : resolve(derived),
    ),
  );
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(salt)}$${b64(key)}`;
}
