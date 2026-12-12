import type { PolicyCode } from './auth.ts';

// The policy for new passwords (A5). It lives in shared/ so the web app gives the same answer before submitting.
// There are no composition rules, paste is allowed, and every Unicode letter counts.

export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_LENGTH = 256;

const MESSAGES: Record<PolicyCode, string> = {
  TOO_SHORT: 'Use at least 15 characters. A short phrase is easiest to remember.',
  TOO_LONG: 'Use at most 256 characters.',
  TOO_REPETITIVE: 'Use more different characters.',
  TOO_COMMON: 'This password is too easy to guess. Try a phrase of your own.',
};

/** Fewer different characters than this (ignoring case and whitespace) is too repetitive. */
const MIN_DISTINCT = 5;
/** Fewer code points than this left once the context words, digits and symbols are gone is too common. */
const MIN_LEFT = 5;

/**
 * A keyboard row run, the alphabet and the digits, each repeated so that a whole password fits inside, forwards and
 * backwards. (An all-digit password is also too common by the second rule.)
 */
const RUNS = ['qwertyuiopasdfghjklzxcvbnm', 'abcdefghijklmnopqrstuvwxyz', '01234567890'].flatMap((run) => {
  const repeated = run.repeat(Math.ceil(MAX_PASSWORD_LENGTH / run.length) + 1);
  return [repeated, [...repeated].reverse().join('')];
});

/** Invisible format characters (category Cf): zero-width spaces and joiners, bidi marks, and the like. */
const INVISIBLE = /\p{Cf}/gu;
/** Punctuation and symbols. */
const SYMBOLS = /[\p{P}\p{S}]/gu;
const DIGITS = /\p{N}/gu;

/**
 * Words that say nothing about the person. They are looked for among the letters alone, digits and symbols already
 * gone, so a digit in a word goes too: `passw0rd` is the letters `passwrd`.
 */
const CONTEXT_WORDS = [
  'password', 'passw0rd', 'instagram', 'insta', 'saved', 'posts',
  'dashboard', 'qwerty', 'letmein', 'welcome', 'iloveyou', 'admin',
].map((word) => word.replace(DIGITS, ''));

/** NFKC: the same phrase typed with presentation forms, full-width or decomposed letters becomes the same string. */
export function normalizePassword(raw: string): string {
  return raw.normalize('NFKC');
}

/** The code points left of `text`. */
const count = (text: string) => [...text].length;

/**
 * The fewest code points left of `compact` (lower-cased, no whitespace, no invisible characters) once digits,
 * punctuation and symbols are gone and context words are taken out, over every choice of non-overlapping matches (A5b).
 * Not a leftmost scan: in `savedashboard`, taking `saved` out leaves `ashboard` (8), and taking `dashboard` out leaves
 * `save` (4). A small dynamic program over positions: `left[i]` is the fewest of the first `i` letters no word covers.
 */
function leftOver(compact: string): number {
  const letters = [...compact.replace(SYMBOLS, '').replace(DIGITS, '')];
  const left = [0];
  for (let end = 1; end <= letters.length; end++) {
    let fewest = left[end - 1] + 1; // this letter is the person's own
    for (const word of CONTEXT_WORDS) {
      const start = end - word.length; // the words are ASCII, so a word's length is its code points
      if (start >= 0 && letters.slice(start, end).join('') === word) fewest = Math.min(fewest, left[start]);
    }
    left.push(fewest);
  }
  return left[letters.length];
}

/**
 * Whether `raw` may become the password, checked after NFKC with lengths in code points. Invisible format characters
 * (Cf) count only toward TOO_LONG, so the work stays bounded; every other rule sees the password without them.
 */
export function checkPasswordPolicy(raw: string): { ok: true } | { ok: false; code: PolicyCode; message: string } {
  const refuse = (code: PolicyCode) => ({ ok: false as const, code, message: MESSAGES[code] });
  const password = normalizePassword(raw);
  // Taking a format character out can let its neighbors compose (e, joiner, combining acute), so normalize again.
  const visible = normalizePassword(password.replace(INVISIBLE, ''));
  if (count(visible) < MIN_PASSWORD_LENGTH) return refuse('TOO_SHORT');
  if (count(password) > MAX_PASSWORD_LENGTH) return refuse('TOO_LONG');

  const compact = visible.toLowerCase().replace(/\s/gu, '');
  if (new Set(compact).size < MIN_DISTINCT) return refuse('TOO_REPETITIVE');
  if (RUNS.some((run) => run.includes(compact))) return refuse('TOO_COMMON');
  if (leftOver(compact) < MIN_LEFT) return refuse('TOO_COMMON');
  return { ok: true };
}
