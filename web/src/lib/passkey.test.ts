import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atLocalhost, passkeyName } from './passkey.ts';

test('a page at loopback opens at localhost, same port, path and query', () => {
  assert.equal(atLocalhost('http://127.0.0.1:4317/settings?x=1'), 'http://localhost:4317/settings?x=1');
  assert.equal(atLocalhost('http://[::1]:4317/'), 'http://localhost:4317/');
});

test('a new passkey is named after the browser and device that add it', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
  assert.equal(passkeyName(`${mac} Chrome/141.0.0.0 Safari/537.36`), 'Chrome on Mac');
  assert.equal(passkeyName(`${mac} Version/26.1 Safari/605.1.15`), 'Safari on Mac');
  assert.equal(passkeyName(`${mac} Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0`), 'Edge on Mac');
  assert.equal(passkeyName('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) Version/26.1 Safari/605.1.15'), 'Safari on iPhone');
  assert.equal(passkeyName('curl/8'), 'Browser');
});
