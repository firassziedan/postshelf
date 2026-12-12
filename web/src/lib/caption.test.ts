import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionText } from './caption.ts';

test('a caption is shown without the blank lines and spaces at its edges, its own line breaks kept', () => {
  assert.equal(captionText('\n\nHello\nworld  \n'), 'Hello\nworld');
  assert.equal(captionText('   مرحبا\n\nبالعالم\t'), 'مرحبا\n\nبالعالم');
  assert.equal(captionText(' \n\t '), '');
  assert.equal(captionText('as is'), 'as is');
});
