import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrations.ts';
import { buildApp } from '../src/http/app.ts';
import { createInstagramService } from '../src/instagram/service.ts';
import { seedLibrary, tempDir } from './helpers.ts';

test('a write while another process holds the library says so, as 503 BUSY, and changes nothing', async (t) => {
  const dataDir = tempDir();
  const config = loadConfig({ IGD_DATA_DIR: dataDir, IGD_PORT: '4317' });
  const db = openDatabase(config.dbPath);
  migrate(db);
  const { p1 } = seedLibrary(db);
  // Give up at once instead of after the usual 5 s wait for the lock.
  db.exec('PRAGMA busy_timeout = 0');
  const instagram = createInstagramService({ db, config });
  const app = await buildApp({ db, config: { ...config, webDistDir: join(dataDir, 'none') }, instagram });
  // The other process: an import from the terminal, in the middle of its commit.
  const other = openDatabase(config.dbPath);
  t.after(async () => {
    await app.close();
    other.close();
    db.close();
  });
  other.exec('BEGIN IMMEDIATE');

  const headers = { host: '127.0.0.1:4317', 'x-requested-by': 'postshelf' };
  const res = await app.inject({ method: 'PATCH', url: `/api/posts/${p1}`, headers, payload: { watched: true } });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), {
    error: 'The library is being written by another process (an import from the terminal?). Try again in a moment.',
    code: 'BUSY',
  });

  other.exec('ROLLBACK');
  const after = await app.inject({ method: 'PATCH', url: `/api/posts/${p1}`, headers, payload: { watched: true } });
  assert.equal(after.statusCode, 200, 'once the other process is done, the same write works');
});
