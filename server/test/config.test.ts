import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { tempDir } from './helpers.ts';

test('loadConfig defaults: loopback host, port 4317, <repo>/data', () => {
  const c = loadConfig({});
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 4317);
  assert.ok(existsSync(join(c.rootDir, 'package.json')), 'rootDir is the repo root');
  assert.equal(c.dataDir, join(c.rootDir, 'data'));
  assert.equal(c.dbPath, join(c.dataDir, 'library.db'));
  assert.equal(c.backupsDir, join(c.dataDir, 'backups'));
  assert.equal(c.importsDir, join(c.dataDir, 'imports'));
  assert.equal(c.thumbsDir, join(c.dataDir, 'thumbs'));
  assert.equal(c.mediaDir, join(c.rootDir, 'media'));
  assert.equal(c.webDistDir, join(c.rootDir, 'web', 'dist'));
  assert.deepEqual(c.allowedOrigins, [
    'http://127.0.0.1:4317',
    'http://localhost:4317',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
});

test('loadConfig honours IGD_PORT and an absolute IGD_DATA_DIR', () => {
  const c = loadConfig({ IGD_PORT: '5000', IGD_DATA_DIR: '/var/tmp/igd-data' });
  assert.equal(c.port, 5000);
  assert.equal(c.dataDir, '/var/tmp/igd-data');
  assert.equal(c.dbPath, '/var/tmp/igd-data/library.db');
  assert.equal(c.allowedOrigins[0], 'http://127.0.0.1:5000');
  assert.equal(c.allowedOrigins[1], 'http://localhost:5000');
});

test('a relative IGD_DATA_DIR is resolved against the repo root', () => {
  const c = loadConfig({ IGD_DATA_DIR: '.dev-data' });
  assert.equal(c.dataDir, resolve(c.rootDir, '.dev-data'));
});

test('thumbnails live in the data dir; IGD_MEDIA_DIR moves the downloads, resolved against the repo root', () => {
  const data = loadConfig({ IGD_DATA_DIR: '/var/tmp/igd-data' });
  assert.equal(data.thumbsDir, '/var/tmp/igd-data/thumbs');
  assert.equal(data.mediaDir, join(data.rootDir, 'media'), 'the data dir does not move the media');

  const relative = loadConfig({ IGD_MEDIA_DIR: '.dev-media' });
  assert.equal(relative.mediaDir, resolve(relative.rootDir, '.dev-media'));
  assert.equal(loadConfig({ IGD_MEDIA_DIR: '/var/tmp/igd-media' }).mediaDir, '/var/tmp/igd-media');
  assert.equal(loadConfig({ IGD_MEDIA_DIR: '  ' }).mediaDir, join(relative.rootDir, 'media'), 'blank means the default');
});

test('mediaDirIsDefault: the repo\'s own media folder however it is named, and no other', () => {
  const root = loadConfig({}).rootDir;
  const spellings = ['', '  ', 'media', './media', 'media/', 'media//', './media/../media', join(root, 'media'), `${join(root, 'media')}/`];
  assert.equal(loadConfig({}).mediaDirIsDefault, true, 'unset');
  for (const spelling of spellings) {
    const c = loadConfig({ IGD_MEDIA_DIR: spelling });
    assert.equal(c.mediaDir, join(root, 'media'), JSON.stringify(spelling));
    assert.equal(c.mediaDirIsDefault, true, JSON.stringify(spelling));
  }
  // A folder the user named, never the repo's own: an absolute temp dir (the tests never touch the real media/), and
  // relative ones that only look like it.
  for (const spelling of [tempDir(), join(tempDir(), 'media'), '.dev-media', 'media2', 'media/sub', 'data/media', '..', join(root, 'media-old'), '/media'])
    assert.equal(loadConfig({ IGD_MEDIA_DIR: spelling }).mediaDirIsDefault, false, spelling);
  assert.equal(loadConfig({ IGD_DATA_DIR: tempDir() }).mediaDirIsDefault, true, 'the data dir does not move the media');
});

test('an invalid IGD_PORT is rejected', () => {
  for (const bad of ['abc', '0', '70000', '12.5', '-1', '1e3', '0x10'])
    assert.throws(() => loadConfig({ IGD_PORT: bad }), /IGD_PORT/, bad);
});

test('IGD_TEST_CDN_ORIGIN names a local stand-in for the CDN, on 127.0.0.1 and plain http only', () => {
  assert.equal(loadConfig({}).testCdnOrigin, null);
  assert.equal(loadConfig({ IGD_TEST_CDN_ORIGIN: '' }).testCdnOrigin, null);
  assert.equal(loadConfig({ IGD_TEST_CDN_ORIGIN: '  ' }).testCdnOrigin, null);
  assert.equal(loadConfig({ IGD_TEST_CDN_ORIGIN: 'http://127.0.0.1:4418' }).testCdnOrigin, 'http://127.0.0.1:4418');
  for (const bad of [
    'http://localhost:4418',
    'https://127.0.0.1:4418',
    'http://127.0.0.1',
    'http://127.0.0.1:4418/',
    'http://127.0.0.1:0',
    'http://127.0.0.1:70000',
    'http://user@127.0.0.1:4418',
    'https://scontent.cdninstagram.com',
  ])
    assert.throws(() => loadConfig({ IGD_TEST_CDN_ORIGIN: bad }), /IGD_TEST_CDN_ORIGIN/, bad);
});

test('IGD_LAN: 1 turns phone access on and listens on every interface; unset, blank and 0 keep this computer only', () => {
  for (const off of [undefined, '', '  ', '0']) {
    const { lan, host } = loadConfig(off === undefined ? {} : { IGD_LAN: off });
    assert.deepEqual({ lan, host }, { lan: false, host: '127.0.0.1' }, String(off));
  }
  const on = loadConfig({ IGD_LAN: '1' });
  assert.equal(on.lan, true);
  assert.equal(on.host, '::');
  assert.deepEqual(on.allowedOrigins, loadConfig({}).allowedOrigins, 'the dev origins stay as they are');
});

test('any other IGD_LAN is refused, as a bad IGD_PORT is', () => {
  for (const bad of ['yes', 'true', 'TRUE', 'on', '2', '01', '-1', '1.0', 'false'])
    assert.throws(() => loadConfig({ IGD_LAN: bad }), /IGD_LAN must be 1 \(on\) or 0 \(off\), got "/, bad);
});

test('phone access is opt-in: npm start and npm run dev stay on this computer, npm run start:lan turns it on (L1)', () => {
  const { scripts } = JSON.parse(readFileSync(join(loadConfig({}).rootDir, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  for (const name of ['start', 'dev']) assert.doesNotMatch(scripts[name] ?? '', /IGD_LAN/, name);
  assert.equal(scripts['start:lan'], 'npm run build && IGD_LAN=1 node server/src/main.ts');
});

test("the dev server binds this computer only, and its proxy names the browser and its Host to the API (L10)", async () => {
  const { default: vite } = await import('../../web/vite.config.ts');
  const server = vite.server ?? {};
  assert.equal('host' in server, false, 'no server.host: the dev server keeps binding localhost');
  const api = server.proxy?.['/api'];
  assert.ok(typeof api === 'object', 'the /api proxy');
  // Host rewritten to the API's own; x-forwarded-for and x-forwarded-host, which fromThisMac and mayStore read.
  assert.equal(api.changeOrigin, true);
  assert.equal(api.xfwd, true);
});
