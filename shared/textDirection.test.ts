import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionDirection } from './textDirection.ts';

test('captions that start with a tag, mention, link, emoji or number are judged by their first real letter', () => {
  for (const s of [
    '#explore مرحبا بكم',
    '@amr رسالة اليوم',
    'https://x.com/a صور',
    '😂😂 ضحك',
    '١٢٣ عربي',
    'صور نادرة',
  ])
    assert.equal(captionDirection(s), 'rtl', s);
});

test('Latin text, empty text and text with nothing to judge by are left to right', () => {
  for (const s of ['Hello مرحبا', '', '#only #tags', 'Plans vs. Reality 😂'])
    assert.equal(captionDirection(s), 'ltr', s);
});

test('everything that is skipped can be stacked in front of the first letter', () => {
  const arabic = 'وصفة سهلة';
  for (const prefix of [
    '#food #recipe @chef_ali.official https://example.com/p/abc?x=1&y=2 www.example.com 🍕🔥 2024 - ',
    '\n\n   ... !!! ',
    '@a @b @c 1 2 3 ',
  ])
    assert.equal(captionDirection(prefix + arabic), 'rtl', prefix);
  assert.equal(captionDirection('#وصفة @chef https://x.com/a Easy recipe'), 'ltr');
});

test('a caption that is only tags is judged by its first tag, never by tags after real text', () => {
  // Captions shaped like real ones: hashtags and nothing else.
  assert.equal(captionDirection('#اكسبلور #fyp #coffee #1m'), 'rtl');
  assert.equal(captionDirection('🍃✨\n\n#مدينة #اكسبلور #v60 #قهوة'), 'rtl');
  assert.equal(captionDirection('#fyp #اكسبلور'), 'ltr');
  assert.equal(captionDirection('#1 #2 #مرحبا'), 'rtl');
  assert.equal(captionDirection('@amr #مرحبا'), 'rtl');
  // Text outside the tags always wins over them.
  assert.equal(captionDirection('#مرحبا hello'), 'ltr');
  assert.equal(captionDirection('#hello مرحبا'), 'rtl');
  assert.equal(captionDirection('#مرحبا https://x.com/a 123'), 'rtl');
});

test('Hebrew, Persian and Urdu count as right to left, other scripts do not', () => {
  assert.equal(captionDirection('#tag שלום עולם'), 'rtl');
  assert.equal(captionDirection('@x سلام دنیا'), 'rtl');
  assert.equal(captionDirection('😂 یہ اردو ہے'), 'rtl');
  assert.equal(captionDirection('@x 你好 مرحبا'), 'ltr');
  assert.equal(captionDirection('Привет مرحبا'), 'ltr');
});

test('a hashtag or mention only ends at a character that cannot be part of it', () => {
  assert.equal(captionDirection('#tag.مرحبا'), 'rtl');
  assert.equal(captionDirection('@amr_x,مرحبا'), 'rtl');
  assert.equal(captionDirection('#tag-hello'), 'ltr');
  assert.equal(captionDirection('# مرحبا'), 'rtl');
  assert.equal(captionDirection('@ مرحبا'), 'rtl');
});

test('a very long caption of skippable text is still judged', () => {
  assert.equal(captionDirection('#a '.repeat(50_000) + 'مرحبا'), 'rtl');
  assert.equal(captionDirection('😂'.repeat(100_000)), 'ltr');
});
