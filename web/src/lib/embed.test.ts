import assert from 'node:assert/strict';
import { test } from 'node:test';
import { embedUrl } from './embed.ts';

test('embedUrl', () => {
  assert.equal(embedUrl('post', 'DEMOpost002'), 'https://www.instagram.com/p/DEMOpost002/embed/');
  assert.equal(embedUrl('reel', 'DEMOreel001'), 'https://www.instagram.com/reel/DEMOreel001/embed/');
  assert.equal(embedUrl('tv', 'B1x2y3z4abc'), 'https://www.instagram.com/tv/B1x2y3z4abc/embed/');
});

test('a shortcode cannot change the path of the embed', () => {
  assert.equal(embedUrl('post', '../accounts/login'), 'https://www.instagram.com/p/..%2Faccounts%2Flogin/embed/');
  assert.equal(embedUrl('reel', 'a?b#c'), 'https://www.instagram.com/reel/a%3Fb%23c/embed/');
});
