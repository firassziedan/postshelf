import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { Database } from 'node:sqlite';
import type { ImportPreview, ImportResult, ImportSummary } from '../../shared/types.ts';
import { buildTestApp, multipartUpload, seedLibrary, writeExport } from './helpers.ts';
import type { ExportItem } from './helpers.ts';

const HOST = { host: '127.0.0.1:4317' };
const WRITE = { ...HOST, 'x-requested-by': 'postshelf' };

async function setup(t: TestContext, opts: Parameters<typeof buildTestApp>[0] = {}) {
  const ctx = await buildTestApp(opts);
  t.after(() => ctx.app.close());
  return ctx;
}

const exportJson = (items: ExportItem[]) => readFileSync(writeExport(items), 'utf8');
const A = { code: 'A', savedAt: 100 };
const B = { code: 'B', savedAt: 200 };
const C = { code: 'C', savedAt: 300 };

type Upload = { name: string; content: string }[];

async function upload(app: FastifyInstance, files: Upload, fields: Record<string, string> = {}) {
  const { payload, contentType } = await multipartUpload(files, fields);
  const headers = { ...WRITE, 'content-type': contentType };
  return app.inject({ method: 'POST', url: '/api/imports', headers, payload });
}
const listImports = async (app: FastifyInstance) =>
  (await app.inject({ url: '/api/imports', headers: HOST })).json() as ImportSummary[];
const post = (app: FastifyInstance, url: string) => app.inject({ method: 'POST', url, headers: WRITE });
const leftovers = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const count = (db: Database, table: string, where = '1') =>
  Number((db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n);

test('upload → preview → commit', async (t) => {
  const { app, db, config } = await setup(t);
  const res = await upload(app, [{ name: 'saved_posts.json', content: exportJson([A, B]) }]);
  assert.equal(res.statusCode, 200);
  const preview = res.json() as ImportPreview;
  assert.equal(preview.newCount, 2);
  assert.equal(preview.itemsInFile, 2);
  assert.deepEqual(preview.filenames, ['saved_posts.json']);
  assert.equal(count(db, 'posts'), 0); // staged, not imported
  assert.deepEqual(leftovers(config.importsDir), []); // the uploaded copy is gone once staged

  const staged = await listImports(app);
  assert.deepEqual(staged.map((i) => [i.id, i.status]), [[preview.importId, 'staged']]);

  const commit = await post(app, `/api/imports/${preview.importId}/commit`);
  assert.equal(commit.statusCode, 200);
  const result = commit.json() as ImportResult;
  assert.equal(result.added, 2);
  assert.ok(result.backupPath !== null && existsSync(result.backupPath));
  assert.equal(count(db, 'posts'), 2);

  const again = await post(app, `/api/imports/${preview.importId}/commit`);
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().code, 'CONFLICT');
  const history = await listImports(app);
  assert.equal(history[0].status, 'committed');
  assert.equal(history[0].added, 2);
  assert.equal(count(db, 'posts'), 2);
});

test('a commit still answers with its result when an old backup cannot be deleted afterwards', async (t) => {
  const { app, db, config } = await setup(t);
  // Ten older backups, the oldest a folder with something in it (unlink refuses it): the rotation fails.
  mkdirSync(config.backupsDir, { recursive: true });
  for (let i = 1; i <= 10; i++) {
    const name = join(config.backupsDir, `library-202001${String(i).padStart(2, '0')}-000000-import.db`);
    if (i > 1) writeFileSync(name, '');
    else {
      mkdirSync(name);
      writeFileSync(join(name, 'inside'), '');
    }
  }
  const preview = (await upload(app, [{ name: 'saved_posts.json', content: exportJson([A, B]) }])).json() as ImportPreview;
  const commit = await post(app, `/api/imports/${preview.importId}/commit`);
  assert.equal(commit.statusCode, 200, commit.body);
  assert.equal((commit.json() as ImportResult).added, 2);
  assert.equal(count(db, 'posts'), 2);
  assert.equal((await listImports(app))[0].status, 'committed');
});

test('a later export previews and commits its differences', async (t) => {
  const { app, db } = await setup(t);
  const first = (await upload(app, [{ name: 'a.json', content: exportJson([A, B]) }])).json() as ImportPreview;
  await post(app, `/api/imports/${first.importId}/commit`);

  const second = (await upload(app, [{ name: 'b.json', content: exportJson([B, C]) }])).json() as ImportPreview;
  assert.equal(second.newCount, 1);
  assert.equal(second.alreadyPresent, 1);
  assert.equal(second.toMarkRemoved, 1); // A is no longer saved
  const result = (await post(app, `/api/imports/${second.importId}/commit`)).json() as ImportResult;
  assert.deepEqual([result.added, result.markedRemoved], [1, 1]);
  assert.equal(count(db, 'posts'), 3);
});

test('several files, even with the same name, become one import', async (t) => {
  const { app, config } = await setup(t);
  const res = await upload(app, [
    { name: 'saved_posts.json', content: exportJson([A, B]) },
    { name: 'saved_posts.json', content: exportJson([B, C]) },
  ]);
  assert.equal(res.statusCode, 200);
  const preview = res.json() as ImportPreview;
  assert.deepEqual(preview.filenames, ['saved_posts.json', 'saved_posts.json']);
  assert.deepEqual([preview.itemsInFile, preview.newCount, preview.duplicatesInFile], [4, 3, 1]);
  assert.deepEqual(leftovers(config.importsDir), []);
});

test('a hostile file name cannot write outside the imports directory', async (t) => {
  const { app, config } = await setup(t);
  const res = await upload(app, [{ name: '../../../escape ✨.json', content: exportJson([A]) }]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(leftovers(dirname(config.importsDir)).filter((n) => n.includes('escape')), []);
  assert.deepEqual(leftovers(config.importsDir), []);
  // Only the base name is kept for display.
  assert.deepEqual((res.json() as ImportPreview).filenames, ['escape ✨.json']);
});

test('discarding an import', async (t) => {
  const { app, db } = await setup(t);
  const preview = (await upload(app, [{ name: 'a.json', content: exportJson([A]) }])).json() as ImportPreview;
  const discard = await post(app, `/api/imports/${preview.importId}/discard`);
  assert.equal(discard.statusCode, 200);
  assert.deepEqual(discard.json(), { ok: true });
  assert.equal((await listImports(app))[0].status, 'discarded');
  assert.equal(count(db, 'import_items'), 0);
  assert.equal((await post(app, `/api/imports/${preview.importId}/commit`)).statusCode, 409);

  const committed = (await upload(app, [{ name: 'a.json', content: exportJson([A]) }])).json() as ImportPreview;
  await post(app, `/api/imports/${committed.importId}/commit`);
  assert.equal((await post(app, `/api/imports/${committed.importId}/discard`)).statusCode, 409);

  for (const action of ['commit', 'discard']) {
    assert.equal((await post(app, `/api/imports/999/${action}`)).statusCode, 404);
    assert.equal((await post(app, `/api/imports/abc/${action}`)).statusCode, 400);
    assert.equal((await post(app, `/api/imports/0/${action}`)).statusCode, 400);
  }
});

test('an import stuck while being read (the process died) is listed with when it started, and can be discarded', async (t) => {
  const { app, db } = await setup(t);
  db.exec("INSERT INTO imports (id, filenames, status, started_at) VALUES (7, '[\"saved_posts.json\"]', 'staging', 1700000000)");
  db.exec("INSERT INTO import_items (import_id, shortcode, saved_at, payload) VALUES (7, 'A', 1, '{}')");
  const [stuck] = await listImports(app);
  assert.deepEqual([stuck.id, stuck.status, stuck.startedAt, stuck.stagedAt], [7, 'staging', 1700000000, null]);

  assert.equal((await post(app, '/api/imports/7/discard')).statusCode, 200);
  assert.equal((await listImports(app))[0].status, 'discarded');
  assert.equal(count(db, 'import_items'), 0, 'its rows are freed');
});

test('uploading the wrong file is a clean 422', async (t) => {
  const { app, db, config } = await setup(t);
  seedLibrary(db);
  const snapshot = () => ({
    posts: count(db, 'posts'),
    removed: count(db, 'posts', 'removed_at IS NOT NULL'),
    labels: count(db, 'post_labels'),
    folders: count(db, 'folder_posts'),
  });
  const before = snapshot();
  const good = exportJson(Array.from({ length: 40 }, (_, n) => ({ code: `X${n}`, savedAt: 1000 + n })));
  const liked = { likes_media_likes: [{ title: 'someone', string_list_data: [{ href: 'https://www.instagram.com/p/ABC/' }] }] };
  const wrong: [string, string][] = [
    ['not_saved_posts.json', JSON.stringify({ hello: 'world' })],
    ['liked_posts.json', JSON.stringify(liked)],
    ['empty.json', '[]'],
    ['object.json', '{}'],
    ['notes.txt', 'this is not JSON at all'],
    ['saved_posts.json', good.slice(0, Math.floor(good.length * 0.7))], // a download that stopped half way
  ];
  for (const [name, content] of wrong) {
    const res = await upload(app, [{ name, content }]);
    assert.equal(res.statusCode, 422, name);
    assert.equal(res.json().code, 'EXPORT_FORMAT', name);
    assert.equal(typeof res.json().error, 'string');
    assert.deepEqual(await listImports(app), [], name);
    assert.deepEqual(leftovers(config.importsDir), [], name);
    assert.equal(count(db, 'import_items'), 0, name);
  }
  // One bad file among good ones rejects the whole upload.
  const mixed = await upload(app, [
    { name: 'a.json', content: exportJson([A]) },
    { name: 'liked.json', content: '{}' },
  ]);
  assert.equal(mixed.statusCode, 422);
  assert.deepEqual(await listImports(app), []);
  assert.deepEqual(leftovers(config.importsDir), []);

  // The library is exactly as it was: nothing added, no post flagged as removed, no user data touched.
  assert.deepEqual(snapshot(), before);
});

test('upload limits answer 413 and leave nothing behind', async (t) => {
  const { app, db, config } = await setup(t, { maxUploadBytes: 1000 });
  const big = 'x'.repeat(5000);
  const tooBig = await upload(app, [{ name: 'big.json', content: big }]);
  assert.equal(tooBig.statusCode, 413);
  assert.equal(tooBig.json().code, 'FILE_TOO_LARGE');
  assert.deepEqual(leftovers(config.importsDir), []);

  // A good small file next to an oversized one: all or nothing.
  const small = JSON.stringify([{ timestamp: 1 }]);
  const mixed = await upload(app, [
    { name: 'small.json', content: small },
    { name: 'big.json', content: big },
  ]);
  assert.equal(mixed.statusCode, 413);
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.deepEqual(await listImports(app), []);
  assert.equal(count(db, 'import_items'), 0);
});

test('at most 10 files and no other form fields', async (t) => {
  const { app, config } = await setup(t);
  const one = { name: 'a.json', content: exportJson([A]) };
  const eleven = await upload(app, Array.from({ length: 11 }, () => one));
  assert.equal(eleven.statusCode, 413);
  assert.equal(eleven.json().code, 'UPLOAD_LIMIT');
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.deepEqual(await listImports(app), []);

  const ten = await upload(app, Array.from({ length: 10 }, () => one));
  assert.equal(ten.statusCode, 200);
  assert.equal((ten.json() as ImportPreview).duplicatesInFile, 9);

  const extra = await upload(app, [one], { note: 'hello' });
  assert.equal(extra.statusCode, 413);
  assert.equal(extra.json().code, 'UPLOAD_LIMIT');
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.equal((await listImports(app)).length, 1); // only the ten-file import
});

test('a request that is not an upload is a 400', async (t) => {
  const { app, config } = await setup(t);
  const none = await upload(app, []);
  assert.equal(none.statusCode, 400);
  assert.equal(none.json().code, 'VALIDATION');
  const json = await app.inject({ method: 'POST', url: '/api/imports', headers: WRITE, payload: { files: [] } });
  assert.equal(json.statusCode, 400);
  const bare = await post(app, '/api/imports');
  assert.equal(bare.statusCode, 400);
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.deepEqual(await listImports(app), []);
});

test('uploads obey the write guard', async (t) => {
  const { app, config } = await setup(t);
  const { payload, contentType } = await multipartUpload([{ name: 'a.json', content: exportJson([A]) }]);
  for (const headers of [
    { ...HOST, 'content-type': contentType },
    { ...WRITE, 'content-type': contentType, origin: 'http://evil.example' },
  ]) {
    const res = await app.inject({ method: 'POST', url: '/api/imports', headers, payload });
    assert.equal(res.statusCode, 403);
  }
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.deepEqual(await listImports(app), []);
});

test('a body that ends before the file does is a 400, not a hang, and leaves nothing behind', async (t) => {
  const { app, db, config } = await setup(t);
  const boundary = '----cut';
  const disposition = (name: string) => `Content-Disposition: form-data; name="files"; filename="${name}"`;
  const head = (name: string) => `--${boundary}\r\n${disposition(name)}\r\nContent-Type: application/json\r\n\r\n`;
  const whole = exportJson([A, B]);
  const complete = `${head('a.json')}${whole}\r\n`;
  const bodies: [string, string][] = [
    ['inside the file', head('a.json') + whole.slice(0, 40)],
    ['straight after the part headers', head('a.json')],
    ['inside the part headers', `--${boundary}\r\nContent-Disposition: form-data; name="files"; file`],
    ['after the whole file but without the closing boundary', `${complete}--${boundary}`],
    ['inside a second file', complete + head('b.json') + whole.slice(0, 40)],
  ];
  for (const [where, payload] of bodies) {
    const request = app.inject({
      method: 'POST',
      url: '/api/imports',
      headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`no response when the body ends ${where}`)), 3000).unref();
    });
    const res = await Promise.race([request, timeout]);
    assert.equal(res.statusCode, 400, where);
    assert.equal(res.json().code, 'VALIDATION', where);
    assert.deepEqual(leftovers(config.importsDir), [], where);
    assert.deepEqual(await listImports(app), [], where);
    assert.equal(count(db, 'import_items'), 0, where);
  }
  // The same upload, complete, is fine.
  const ok = await upload(app, [{ name: 'a.json', content: whole }]);
  assert.equal(ok.statusCode, 200);
});

test('a disk error while saving the upload stays a 500 and leaves nothing behind', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root can write into a read-only directory');
  const { app, db, config } = await setup(t);
  assert.equal((await upload(app, [{ name: 'a.json', content: exportJson([A]) }])).statusCode, 200); // creates the directory
  chmodSync(config.importsDir, 0o500);
  t.after(() => chmodSync(config.importsDir, 0o700));

  const res = await upload(app, [{ name: 'b.json', content: exportJson([B]) }]);
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.json(), { error: 'Internal server error', code: 'INTERNAL' });
  assert.deepEqual(leftovers(config.importsDir), []);
  assert.equal(count(db, 'imports', "status = 'staging'"), 0);
});
