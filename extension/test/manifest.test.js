import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));

/** Every file of the extension that Chrome loads: everything but the tests. */
function shippedFiles(dir = ROOT) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : shippedFiles(path);
    return [path];
  });
}

test('the manifest is exactly the planned one', () => {
  assert.deepEqual(manifest, {
    manifest_version: 3,
    name: 'PostShelf Bridge',
    version: '0.2.0',
    description: 'Lets your local PostShelf dashboard read your saved posts through this browser. Read-only.',
    minimum_chrome_version: '116',
    background: { service_worker: 'background.js', type: 'module' },
    action: { default_popup: 'popup.html', default_title: 'PostShelf Bridge' },
    permissions: ['storage', 'scripting', 'alarms'],
    host_permissions: ['https://www.instagram.com/*', 'http://127.0.0.1/*'],
  });
});

test('it asks for no broad or powerful permission', () => {
  const asked = [...manifest.permissions, ...manifest.host_permissions, ...(manifest.optional_permissions ?? [])];
  for (const permission of ['<all_urls>', 'cookies', 'webRequest', 'webRequestBlocking', 'declarativeNetRequest', 'debugger', 'tabs', 'history', 'nativeMessaging'])
    assert.equal(asked.includes(permission), false, permission);
  assert.equal(asked.some((permission) => permission.includes('*://*') || permission.startsWith('*://')), false);
  for (const key of ['content_scripts', 'externally_connectable', 'web_accessible_resources', 'content_security_policy', 'optional_host_permissions'])
    assert.equal(key in manifest, false, key);
});

test('the files the manifest names exist, and the popup loads its script as a module with no inline code', () => {
  for (const file of [manifest.background.service_worker, manifest.action.default_popup]) assert.ok(existsSync(join(ROOT, file)), file);
  const html = readFileSync(join(ROOT, 'popup.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /type="module"/);
  assert.match(scripts[0][1], /src="popup\.js"/);
  assert.equal(scripts[0][2].trim(), '');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i); // no inline event handlers
  assert.ok(existsSync(join(ROOT, 'popup.js')));
});

test('no shipped file loads remote code or builds code from text', () => {
  const allowed = ['https://www.instagram.com/', 'http://127.0.0.1', 'ws://127.0.0.1', 'https://www.instagram.com/*', 'http://127.0.0.1/*'];
  // Instagram's origin on its own, exactly: igFetch.js compares the page's `location.origin` with it.
  const exact = ['https://www.instagram.com'];
  for (const path of shippedFiles()) {
    if (!/\.(js|html)$/.test(path)) continue;
    const source = readFileSync(path, 'utf8');
    const name = relative(ROOT, path);
    assert.ok(!/\beval\s*\(|new Function\s*\(|importScripts\s*\(/.test(source), `${name}: code built from text`);
    assert.ok(!/\bimport\s*\(/.test(source), `${name}: dynamic import`);
    for (const [url] of source.matchAll(/\b(?:https?|wss?):\/\/[^\s'"`)<>]*/g))
      assert.ok(exact.includes(url) || allowed.some((prefix) => url.startsWith(prefix)), `${name}: ${url}`);
    for (const [, specifier] of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) assert.match(specifier, /^\.\.?\//, `${name}: ${specifier}`);
    for (const [, src] of source.matchAll(/\bsrc="([^"]+)"/g)) assert.doesNotMatch(src, /^(?:https?:)?\/\//, `${name}: ${src}`);
  }
});

test('the extension ships only JavaScript, JSON and HTML: no build output, no binaries', () => {
  const kinds = new Set(shippedFiles().map((path) => path.split('.').pop()));
  for (const kind of kinds) assert.ok(['js', 'json', 'html'].includes(kind), kind);
});
