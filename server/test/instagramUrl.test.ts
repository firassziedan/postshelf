import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInstagramUrl } from '../src/import/instagramUrl.ts';

test('parseInstagramUrl', () => {
  assert.deepEqual(parseInstagramUrl('https://www.instagram.com/reel/DEMOreel001/'), {
    shortcode: 'DEMOreel001',
    shortcodeRaw: 'DEMOreel001',
    kind: 'reel',
    url: 'https://www.instagram.com/reel/DEMOreel001/',
  });
  assert.equal(parseInstagramUrl('https://www.instagram.com/p/DEMOpost002/')?.kind, 'post');
  assert.equal(parseInstagramUrl('https://www.instagram.com/tv/B1x2y3z4/')?.kind, 'tv');
  assert.equal(parseInstagramUrl('https://www.instagram.com/reels/ABCdef123/')?.kind, 'reel');
  assert.equal(parseInstagramUrl('https://instagram.com/p/ABC123?igsh=x')?.shortcode, 'ABC123');
  const long = parseInstagramUrl(
    'https://www.instagram.com/p/DNZCmWE8gAFXdemo0private0suffix0000_000/',
  );
  assert.equal(long?.shortcode, 'DNZCmWE8gAF');
  assert.equal(long?.shortcodeRaw, 'DNZCmWE8gAFXdemo0private0suffix0000_000');
  for (const bad of ['', 'https://example.com/p/abc/', 'https://www.instagram.com/stories/x/1/', 'not a url'])
    assert.equal(parseInstagramUrl(bad), null);
});

test('parseInstagramUrl rejects non-web protocols, userinfo and explicit ports', () => {
  for (const bad of [
    'javascript://instagram.com/p/abc%0aalert(1)',
    'ftp://instagram.com/p/abc',
    'https://user:pw@instagram.com:8080/p/ABC',
    'https://user@instagram.com/p/ABC',
    'https://instagram.com:8080/p/ABC',
  ])
    assert.equal(parseInstagramUrl(bad), null, bad);
});

test('parseInstagramUrl rejects spoofed hosts', () => {
  for (const bad of ['https://evilinstagram.com/p/abc', 'https://instagram.com@evil.com/p/abc'])
    assert.equal(parseInstagramUrl(bad), null, bad);
});

test('parseInstagramUrl returns a canonical url', () => {
  assert.equal(
    parseInstagramUrl('https://instagram.com/p/ABC123?igsh=x')?.url,
    'https://www.instagram.com/p/ABC123/',
  );
  assert.equal(
    parseInstagramUrl(' https://www.instagram.com/p/ABC/ ')?.url,
    'https://www.instagram.com/p/ABC/',
  );
  assert.equal(
    parseInstagramUrl('http://www.instagram.com/reels/ABCdef123/?utm=1#x')?.url,
    'https://www.instagram.com/reels/ABCdef123/',
  );
  // long private-post codes keep their full raw code in the url
  const raw = 'DNZCmWE8gAFXdemo0private0suffix0000_000';
  assert.equal(
    parseInstagramUrl(`https://www.instagram.com/p/${raw}`)?.url,
    `https://www.instagram.com/p/${raw}/`,
  );
});
