import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPasswordPolicy, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, normalizePassword } from './passwordPolicy.ts';

const refused = (code: string, message: string) => ({ ok: false, code, message });
const TOO_SHORT = refused('TOO_SHORT', 'Use at least 15 characters. A short phrase is easiest to remember.');
const TOO_LONG = refused('TOO_LONG', 'Use at most 256 characters.');
const TOO_REPETITIVE = refused('TOO_REPETITIVE', 'Use more different characters.');
const TOO_COMMON = refused('TOO_COMMON', 'This password is too easy to guess. Try a phrase of your own.');

/** The first `n` code points of a phrase that passes every other rule, long enough for the upper bound. */
const phrase = (n: number) => [...'violet harbor 🚋 '.repeat(20)].slice(0, n).join('');
/** A zero-width space, written as an escape so no invisible character sits in this file. */
const ZWSP = '\u200b';
/**
 * One of each kind of format character (Cf) the policy meets, all written as escapes: left and right marks, the Arabic
 * letter mark, the soft hyphen, the byte order mark and the four bidi isolates. A list picked by hand in place of
 * `\p{Cf}` would miss one of them.
 */
const INVISIBLE_KINDS = ['\u200e', '\u200f', '\u061c', '\u00ad', '\ufeff', '\u2066', '\u2067', '\u2068', '\u2069'];

test('the limits are 15 and 256 code points', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 15);
  assert.equal(MAX_PASSWORD_LENGTH, 256);
});

test('each refusal has its code and its exact copy', () => {
  assert.deepEqual(checkPasswordPolicy('short phrase'), TOO_SHORT);
  assert.deepEqual(checkPasswordPolicy(phrase(257)), TOO_LONG);
  assert.deepEqual(checkPasswordPolicy('abab abab abab abab'), TOO_REPETITIVE);
  assert.deepEqual(checkPasswordPolicy('qwertyuiopasdfghj'), TOO_COMMON);
  assert.deepEqual(checkPasswordPolicy('correct horse battery staple'), { ok: true });
});

test('a password that breaks several rules gets the first refusal, in A5 order', () => {
  assert.deepEqual(checkPasswordPolicy('aaaa'), TOO_SHORT, 'also too repetitive');
  assert.deepEqual(checkPasswordPolicy('qwerty'), TOO_SHORT, 'also too common');
  assert.deepEqual(checkPasswordPolicy('a'.repeat(300)), TOO_LONG, 'also too repetitive');
  assert.deepEqual(checkPasswordPolicy('1111111111111111'), TOO_REPETITIVE, 'also too common: all digits');
});

test('lengths count code points: an emoji is one', () => {
  const fifteen = 'violet harbor 🚋';
  const fourteen = 'violet harbo 🚋';
  assert.equal(fourteen.length, 15, 'fifteen UTF-16 units, but fourteen code points');
  assert.deepEqual(checkPasswordPolicy(fourteen), TOO_SHORT);
  assert.deepEqual(checkPasswordPolicy(fifteen), { ok: true });

  assert.equal(phrase(256).length > 256, true, 'more than 256 UTF-16 units, but 256 code points');
  assert.deepEqual(checkPasswordPolicy(phrase(256)), { ok: true });
  assert.deepEqual(checkPasswordPolicy(phrase(257)), TOO_LONG);
});

test('lengths are counted after NFKC', () => {
  // ㎏ is one code point and becomes "kg"; ﷲ is one and becomes four Arabic letters.
  assert.deepEqual(checkPasswordPolicy('violet harb ㎏'), TOO_SHORT, '14 after NFKC');
  assert.deepEqual(checkPasswordPolicy('violet harbo ㎏'), { ok: true }, '14 code points typed, 15 after NFKC');
  const typed = phrase(255) + 'ﷲ';
  assert.equal([...typed].length, 256);
  assert.deepEqual(checkPasswordPolicy(typed), TOO_LONG, '259 after NFKC');
});

test('invisible format characters (Cf) count for nothing but the upper bound', () => {
  // Zero-width space, non-joiner, joiner and word joiner.
  const invisible = '\u200b\u200c\u200d\u2060';
  assert.deepEqual(checkPasswordPolicy('abcdefgh' + ZWSP.repeat(7)), TOO_SHORT, '15 typed, 8 visible');
  // Seven of any one kind would reach 15 if it were counted, so each kind is checked, and all of them together.
  for (const mark of INVISIBLE_KINDS)
    assert.deepEqual(checkPasswordPolicy('abcdefgh' + mark.repeat(7)), TOO_SHORT, `U+${mark.codePointAt(0)?.toString(16)}`);
  assert.deepEqual(checkPasswordPolicy('abcdefgh' + INVISIBLE_KINDS.map((mark) => mark.repeat(7)).join('')), TOO_SHORT, 'a mix of all');
  assert.deepEqual(checkPasswordPolicy('violet harbo' + INVISIBLE_KINDS.join('') + 'r s'), { ok: true }, '15 visible, and a mix of all');
  assert.deepEqual(checkPasswordPolicy('violet harbo' + INVISIBLE_KINDS.join('') + 'r '), TOO_SHORT, '14 visible, and a mix of all');
  assert.deepEqual(checkPasswordPolicy('a'.repeat(15) + invisible), TOO_REPETITIVE, 'one letter, and four invisible');
  assert.deepEqual(checkPasswordPolicy('correct horse battery staple' + ZWSP), { ok: true });

  // TOO_LONG still counts every code point, so the work stays bounded.
  const letters = 'violetharbor'.repeat(17).slice(0, 200);
  assert.deepEqual(checkPasswordPolicy(letters + ZWSP.repeat(56)), { ok: true }, '256 code points, 200 visible');
  assert.deepEqual(checkPasswordPolicy(letters + ZWSP.repeat(57)), TOO_LONG, '257 code points, 200 visible');
});

test('the keyboard-row rule ignores invisible characters too, and TOO_SHORT beats TOO_LONG', () => {
  assert.deepEqual(checkPasswordPolicy('qwertyuio' + ZWSP.repeat(3) + 'pasdfghjkl'), TOO_COMMON, 'a run with a gap that cannot be seen');
  assert.deepEqual(checkPasswordPolicy(INVISIBLE_KINDS.join('') + 'zyxwvutsrqponmlkji'), TOO_COMMON, 'a backwards run, marked at its start');
  // 303 code points, 3 visible: too long and too short at once.
  assert.deepEqual(checkPasswordPolicy(ZWSP.repeat(300) + 'abc'), TOO_SHORT);
});

test('taking out an invisible character can let its neighbors compose, and the result is counted composed', () => {
  // a, e, i, o, u, each with a joiner and then a combining acute: ten letters once composed, twenty uncomposed.
  const accented = [...'aeiou'].map((vowel) => `${vowel}\u200d\u0301`).join('').repeat(2);
  assert.deepEqual(checkPasswordPolicy(accented), TOO_SHORT);
});

test('full-width letters are normalized before every check', () => {
  assert.equal(normalizePassword('ｐａｓｓ'), 'pass');
  assert.deepEqual(checkPasswordPolicy('ｐａｓｓｗｏｒｄ\u3000ｐａｓｓｗｏｒｄ\u3000１'), TOO_COMMON);
  assert.deepEqual(checkPasswordPolicy('ｖｉｏｌｅｔ ｈａｒｂｏ'), TOO_SHORT, 'twelve code points');
  assert.deepEqual(checkPasswordPolicy('ｖｉｏｌｅｔ ｈａｒｂｏｒ ｓｅａ'), { ok: true });
});

test('an Arabic phrase passes', () => {
  assert.deepEqual(checkPasswordPolicy('كلمة سر طويلة جدا للوحة'), { ok: true });
});

test('fewer than five different characters, ignoring case and whitespace, is too repetitive', () => {
  assert.deepEqual(checkPasswordPolicy('aaaaaaaaaaaaaaaaa'), TOO_REPETITIVE);
  assert.deepEqual(checkPasswordPolicy('AaAa bBbB cCcC dDdD'), TOO_REPETITIVE, 'four letters in two cases');
  assert.deepEqual(checkPasswordPolicy('AaAa bBbB cCcC dDdE'), { ok: true }, 'five');
});

test('a stretch of a keyboard row, the alphabet or the digits is too common, forwards or backwards', () => {
  for (const password of [
    'qwertyuiopasdfghj',
    'zyxwvutsrqponmlkji',
    '123456789012345678',
    'QWERTY UIOP ASDF GH',
    'mnbvcxzlkjhgfdsapoiuytrewq',
    'xyzabcdefghijklmnop',
    'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz',
  ])
    assert.deepEqual(checkPasswordPolicy(password), TOO_COMMON, password);
});

test('a run stretch as long as the longest password, starting mid-run, is too common', () => {
  const stretch = (run: string, from: number) => run.repeat(11).slice(from, from + MAX_PASSWORD_LENGTH);
  const alphabet = stretch('abcdefghijklmnopqrstuvwxyz', 5);
  const keyboardBackwards = stretch([...'qwertyuiopasdfghjklzxcvbnm'].reverse().join(''), 7);
  for (const password of [alphabet, keyboardBackwards]) {
    assert.equal([...password].length, MAX_PASSWORD_LENGTH);
    assert.deepEqual(checkPasswordPolicy(password), TOO_COMMON, password.slice(0, 30));
  }
});

test('context words with digits and symbols are too common', () => {
  for (const password of [
    'Instagram2026!!!!',
    'password password 1',
    'Passw0rd Passw0rd!!',
    'saved posts dashboard',
    'admin admin admin 2026',
    'iloveyou letmein 99',
    'insta insta insta 1ab',
    'instagram ab 2026!!',
    'Instagram 2026 !!!!!!',
    'admin $$$ +++ 2026 ~~',
    'Pass-word-2026!!',
    'pass.word 2026!!!',
    'Pass_word_2026!!!',
    'dash-board 2026 !!!!',
    `pass${ZWSP}word 2026 !!!!!`, // the invisible character does not split the word
  ])
    assert.deepEqual(checkPasswordPolicy(password), TOO_COMMON, password);
});

test('the context words are matched wherever they sit, whichever choice leaves the least over', () => {
  // `saved` and `dashboard` overlap in `savedashboard`: taking `saved` out leaves `ashboard` (8), taking `dashboard`
  // out leaves `save` (4). The smallest leftover counts, however the person spaced it or what follows.
  for (const password of ['save dashboard 2026!!', 'save dashboard 2026 !!', 'savedashboard2026!!', 'save-dashboard 2026!!', 'SAVE_DASHBOARD_2026!!'])
    assert.deepEqual(checkPasswordPolicy(password), TOO_COMMON, password);
  // Symbols and digits are out before the words are looked for, so they cannot hide one: `pass-word` is `password`.
  for (const password of ['pass1word 2026 !!!', 'p.a.s.s.w.o.r.d 2026!', 'insta4gram 2026 ??'])
    assert.deepEqual(checkPasswordPolicy(password), TOO_COMMON, password);
  // Using a matched word can be the worse choice, so a rule of "a match always wins" is not the minimum. `letmein` and
  // `insta` overlap on `in`: `letmein` out leaves `sta` (3), `insta` out leaves `letme` (5). The smaller one counts.
  assert.deepEqual(checkPasswordPolicy('letmeinsta 2026!!!!'), TOO_COMMON);
  // Two matches can beat the one they both overlap, so no single word decides: in `adminstadmin`, the two `admin`s
  // out leave `st` (2), while `insta` out leaves `adm` and `dmin` (7), where no word is left to take. The mirror of
  // it, `instadminsta`: the two `insta`s out leave `dm` (2), while `admin` out leaves `inst` and `sta` (7). `insta` and
  // `admin` are both 5 letters, so these two cases defeat a longest-first rule that breaks that tie by the order of the
  // word list: `insta` first fails the first, `admin` first fails the second.
  assert.deepEqual(checkPasswordPolicy('adminstadmin 2026!!'), TOO_COMMON);
  assert.deepEqual(checkPasswordPolicy('instadminsta 2026!!'), TOO_COMMON);
});

/** A small seeded generator (mulberry32), so that every run builds the same strings. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The context words as the policy reads them: the digits are gone before it looks for a word, so `passw0rd` is `passwrd`. */
const WORDS = [
  'password', 'passwrd', 'instagram', 'insta', 'saved', 'posts', 'dashboard', 'qwerty', 'letmein', 'welcome', 'iloveyou', 'admin',
];
/** Filler letters come from the letters of the words, so that the filler makes and breaks matches. */
const LETTERS = [...new Set(WORDS.join(''))];
/** Letters that no word contains, so that each one stays the person's own. */
const STRAY = [...'xzjkf'];
/** Digits and symbols, which the policy takes out before it looks for a word. */
const MARKS = ['-', '_', '.', '!', '$', '2', '0', '6'];
const SEPARATORS = [' ', ' ', ...MARKS];

/** What the policy looks for the words in: lower case, and nothing but letters (the test's strings are ASCII). */
const lettersOf = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');

/**
 * The fewest letters left of `letters` over every choice of non-overlapping word matches, by plain recursion on the
 * position: the letter at `at` is either left over, or the start of a word that is taken out.
 */
function fewestLeft(letters: string): number {
  const memo = new Map<number, number>();
  const from = (at: number): number => {
    if (at >= letters.length) return 0;
    const known = memo.get(at);
    if (known !== undefined) return known;
    let fewest = 1 + from(at + 1);
    for (const word of WORDS) if (letters.startsWith(word, at)) fewest = Math.min(fewest, from(at + word.length));
    memo.set(at, fewest);
    return fewest;
  };
  return from(0);
}

/**
 * 2 000 strings built from the context words, filler letters, digits, symbols and spaces, each checked against the
 * brute-force reference. Where words overlap the choice matters, so most pieces are chains of overlapping words; and the
 * stray letters put the leftover at 4 or 5, where one letter more or less turns the verdict. A leftmost scan, and a
 * longest-first greedy that closes up the letters around each word it takes out (whatever its tie order), are wrong on
 * some of them.
 */
test('on 2 000 seeded strings, the context-word verdict is the smallest leftover over every choice of matches', () => {
  const next = seeded(2026_10_26);
  const below = (n: number) => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => items[below(items.length)];
  /** Two to four words in a row, mostly each starting where the one before ends: `saved` and `dashboard` share the `d`. */
  const chain = () => {
    let text = pick(WORDS);
    for (let more = 1 + below(3); more > 0; more--) {
      const joins = WORDS.flatMap((word) =>
        Array.from({ length: Math.min(text.length, word.length) - 1 }, (_, n) => n + 1)
          .filter((shared) => text.endsWith(word.slice(0, shared)))
          .map((shared) => word.slice(shared)),
      );
      text += joins.length > 0 && next() < 0.9 ? pick(joins) : pick(WORDS);
    }
    return text;
  };
  /** A whole word, a stretch of one, a chain of words, or one to three filler letters. */
  const piece = () => {
    const kind = next();
    if (kind < 0.1) return pick(WORDS);
    if (kind < 0.2) {
      const word = pick(WORDS);
      const length = 1 + below(word.length - 1);
      const from = below(word.length - length + 1);
      return word.slice(from, from + length);
    }
    if (kind < 0.9) return chain();
    return Array.from({ length: 1 + below(3) }, () => pick(LETTERS)).join('');
  };
  /** One or two pieces, stray letters to leave 4 or 5 of the person's own, a digit or symbol, and separators up to 15. */
  const build = () => {
    let text = '';
    for (let pieces = 1 + below(2); pieces > 0; pieces--) {
      const one = piece();
      text += next() < 0.2 ? one.toUpperCase() : one;
      if (next() < 0.5) text += pick(SEPARATORS);
    }
    const left = fewestLeft(lettersOf(text));
    if (left < 5) text += Array.from({ length: pick([4, 5]) - left }, () => pick(STRAY)).join('');
    text += pick(MARKS);
    while (text.length < MIN_PASSWORD_LENGTH) text += pick(SEPARATORS); // only non-letters are added
    return text;
  };

  let common = 0;
  let fine = 0;
  for (let n = 0; n < 2_000; n++) {
    const text = build();
    // Only a string that passes the length, repetition and keyboard-run rules is left to the context-word rule (these
    // strings are ASCII, so their length in UTF-16 units is their length in code points). A run is all letters or all
    // digits, so a letter beside a character that is no letter rules it out.
    const compact = text.toLowerCase().replace(/\s/g, '');
    const longEnough = text.length >= MIN_PASSWORD_LENGTH && text.length <= MAX_PASSWORD_LENGTH;
    const reaches = longEnough && new Set(compact).size >= 5 && /[a-z]/.test(compact) && /[^a-z]/.test(compact);
    if (!reaches) continue;
    const tooCommon = fewestLeft(lettersOf(text)) < 5;
    assert.deepEqual(checkPasswordPolicy(text), tooCommon ? TOO_COMMON : { ok: true }, JSON.stringify(text));
    if (tooCommon) common += 1;
    else fine += 1;
  }
  assert.ok(common + fine > 1_900, `almost every string is compared: ${common + fine}`);
  assert.ok(common > 300 && fine > 300, `both verdicts are reached: ${common} too common, ${fine} fine`);
});

test('five code points of your own are enough, four are not', () => {
  assert.deepEqual(checkPasswordPolicy('instagram 2026 abcd'), TOO_COMMON);
  assert.deepEqual(checkPasswordPolicy('instagram 2026 abcde'), { ok: true });
  // The same boundary where the words overlap: `dashboard` out leaves `save` (4) and then what the person added.
  assert.deepEqual(checkPasswordPolicy('save dashboard 2026'), TOO_COMMON, '4 left');
  assert.deepEqual(checkPasswordPolicy('save dashboard x'), { ok: true }, '5 left');
  assert.deepEqual(checkPasswordPolicy('savedashboard2026!!x'), { ok: true }, '5 left, digits and symbols around');
  // The boundary where the better choice is the earlier match: `letmein` out leaves `stax` (4) and `staxy` (5), while
  // `insta` out would leave `letmex` (6) and `letmexy` (7).
  assert.deepEqual(checkPasswordPolicy('letmeinsta 2026!!!!x'), TOO_COMMON, '4 left');
  assert.deepEqual(checkPasswordPolicy('letmeinsta 2026!!!!xy'), { ok: true }, '5 left');
});

test('a phrase of your own passes, even around a context word', () => {
  for (const password of [
    'correct horse battery staple',
    'my instagram saved cooking ideas',
    'Tea at 5, then the harbor walk!',
  ])
    assert.deepEqual(checkPasswordPolicy(password), { ok: true }, password);
});
