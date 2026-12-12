import assert from 'node:assert/strict';
import { test } from 'node:test';
import { thumbSrc } from './thumb.ts';

test('a thumbnail URL names the post by its library id and its version, and there is none without a version', () => {
  assert.equal(thumbSrc({ id: 42, thumbVersion: 1761400000 }), '/api/posts/42/thumb?v=1761400000');
  assert.equal(thumbSrc({ id: 42, thumbVersion: null }), null);
  assert.equal(thumbSrc({ id: 1, thumbVersion: 0 }), '/api/posts/1/thumb?v=0');
});

test('a thumbnail URL carries no Instagram code, even when built from a whole card (A19a)', () => {
  // A URL the page loaded outlives a lock where no script clears it: Chrome's Largest Contentful Paint entries keep it.
  const card = { id: 7, shortcode: 'BNtzJUdjAAB', thumbVersion: 1761400000 };
  const src = thumbSrc(card);
  assert.equal(src, '/api/posts/7/thumb?v=1761400000');
  assert.doesNotMatch(src ?? '', /BNtzJUdjAAB/);
});
