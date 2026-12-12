import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POST_KIND } from './postKind.ts';

test('each kind of post has one icon and name, and a badge made of the two, wherever it is shown', () => {
  assert.deepEqual(
    Object.entries(POST_KIND).map(([kind, k]) => [kind, k.icon, k.name, k.badge]),
    [
      ['reel', '▶', 'Reel', '▶ Reel'],
      ['post', '▦', 'Post', '▦ Post'],
      ['tv', '▶', 'IGTV', '▶ IGTV'],
    ],
  );
});
