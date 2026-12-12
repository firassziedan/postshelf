import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../src/library/errors.ts';
import { pkToShortcode, shortcodeToPk } from '../src/instagram/shortcode.ts';

test('shortcodeToPk reads the shortcode as a base-64 number', () => {
  assert.equal(shortcodeToPk('Yq-94Rgccc'), '444444444444444444');
  assert.equal(shortcodeToPk('DEwZXFlN8cc'), '3544444444444444444');
  assert.equal(shortcodeToPk('A'), '0');
  assert.equal(shortcodeToPk('B'), '1');
  assert.equal(shortcodeToPk('_'), '63');
  assert.equal(shortcodeToPk('BA'), '64');
});

test('pkToShortcode is the inverse and keeps ids above 2^53 exact', () => {
  assert.equal(pkToShortcode('444444444444444444'), 'Yq-94Rgccc');
  assert.equal(pkToShortcode('3544444444444444444'), 'DEwZXFlN8cc');
  assert.equal(pkToShortcode('0'), 'A');
  assert.equal(pkToShortcode('63'), '_');
  assert.equal(pkToShortcode('64'), 'BA');
  for (const code of ['Yq-94Rgccc', 'DEwZXFlN8cc', 'DC5-PPwtHHH', 'DEI6_I-YVVX', 'B', '__', 'a-b_C9'])
    assert.equal(pkToShortcode(shortcodeToPk(code)), code, code);
  // 2^53 + 1 is not representable as a double; a BigInt-based codec keeps it.
  assert.equal(shortcodeToPk(pkToShortcode('9007199254740993')), '9007199254740993');
});

test('shortcodeToPk rejects anything outside A-Z a-z 0-9 - _', () => {
  for (const bad of ['ab$c', 'ab c', 'ab/c', 'ab.c', 'ab=c', 'é', 'ab\n', '', ' '])
    assert.throws(() => shortcodeToPk(bad), ValidationError, JSON.stringify(bad));
});

test('pkToShortcode rejects anything that is not a decimal id', () => {
  for (const bad of ['', '-1', '1.5', '12a', ' 12', '1e3', '0x10', '١٢٣'])
    assert.throws(() => pkToShortcode(bad), ValidationError, JSON.stringify(bad));
});
