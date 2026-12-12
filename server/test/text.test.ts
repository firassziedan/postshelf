import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixDeep, fixMojibake } from '../src/text/mojibake.ts';
import { buildSearchText, normalizeForSearch } from '../src/text/normalize.ts';

test('fixMojibake repairs latin-1-escaped UTF-8', () => {
  assert.equal(fixMojibake('Plans vs. Reality ð\u009f\u0098\u0082'), 'Plans vs. Reality 😂');
  assert.equal(fixMojibake('Ø§Ù\u0083Ø³Ø¨Ù\u0084Ù\u0088Ø±'), 'اكسبلور');
  assert.equal(fixMojibake('SÄ© Demo'), 'Sĩ Demo');
});

test('fixMojibake is idempotent and leaves good text alone', () => {
  for (const s of ['مرحبا', 'café', '', 'plain ascii', '😂']) assert.equal(fixMojibake(s), s);
  const once = fixMojibake('ð\u009f\u0098\u0082');
  assert.equal(fixMojibake(once), once);
});

test('fixDeep walks arrays and objects', () => {
  assert.deepEqual(fixDeep({ a: ['ð\u009f\u0098\u0082'], n: 1, z: null }), {
    a: ['😂'],
    n: 1,
    z: null,
  });
});

test('normalizeForSearch', () => {
  assert.equal(normalizeForSearch('الطَّبْخُ'), 'الطبخ');
  assert.equal(normalizeForSearch('أحمد إسلام آمن'), 'احمد اسلام امن');
  assert.equal(normalizeForSearch('مدرسة على'), 'مدرسه علي');
  assert.equal(normalizeForSearch('مـــرحبا'), 'مرحبا');
  assert.equal(normalizeForSearch('Café ÉCOLE'), 'cafe ecole');
});

test('normalizeForSearch strips invisible format characters', () => {
  assert.equal(normalizeForSearch('ال\u200Fطبخ'), 'الطبخ'); // RLM inside a word
  assert.equal(normalizeForSearch('\u202Bمرحبا\u202C \u200Eworld\uFEFF'), 'مرحبا world'); // bidi embeddings, LRM, BOM
  assert.equal(normalizeForSearch('می\u200Cخواهم'), 'میخواهم'); // ZWNJ
});

test('buildSearchText includes every searchable field normalized', () => {
  const t = buildSearchText({
    caption: 'Hello',
    ownerUsername: 'Seademo',
    ownerName: 'Sĩ Demo',
    hashtags: ['sea'],
    note: 'Try',
  });
  for (const w of ['hello', 'seademo', 'si demo', 'sea', 'try']) assert.ok(t.includes(w), w);
});
