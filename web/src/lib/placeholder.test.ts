import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeholderGradient } from './placeholder.ts';

test('placeholderGradient is deterministic', () => {
  assert.equal(placeholderGradient('seademo'), placeholderGradient('seademo'));
  assert.notEqual(placeholderGradient('seademo'), placeholderGradient('aya.reads'));
  assert.ok(placeholderGradient(null).startsWith('linear-gradient('));
});

test('every owner gets a valid gradient, including empty and non-Latin names', () => {
  for (const owner of ['a', 'amr.reads_99', 'أحمد', '😂', 'x'.repeat(5000)])
    assert.match(placeholderGradient(owner), /^linear-gradient\(\d+deg, hsl\(\d+ \d+% \d+%\), hsl\(\d+ \d+% \d+%\)\)$/, owner);
});

test('unknown and empty owners share the neutral grey, which no real owner gets', () => {
  const grey = placeholderGradient(null);
  assert.equal(placeholderGradient(''), grey);
  assert.match(grey, /hsl\(\d+ 0% \d+%\)/);
  for (const owner of ['seademo', 'aya.reads', 'zzz', 'chef_ali', 'travel.with.sara']) {
    assert.notEqual(placeholderGradient(owner), grey, owner);
    assert.doesNotMatch(placeholderGradient(owner), / 0% /, owner);
  }
});

test('owners spread over the colour wheel', () => {
  const owners = Array.from({ length: 200 }, (_, i) => `user_${i}`);
  assert.ok(new Set(owners.map(placeholderGradient)).size > 150);
});
