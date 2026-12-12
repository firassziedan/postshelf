import { ValidationError } from '../library/errors.ts';

// Instagram writes a post's numeric id (its pk) in base 64 with this alphabet to make the shortcode in a URL.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const SHORTCODE_RE = /^[A-Za-z0-9_-]+$/;
const PK_RE = /^[0-9]+$/;

/** The numeric id behind a shortcode, as a decimal string (it is past 2^53, so never a number). */
export function shortcodeToPk(code: string): string {
  if (!SHORTCODE_RE.test(code)) throw new ValidationError('A shortcode uses only letters, digits, - and _');
  let pk = 0n;
  for (const char of code) pk = pk * 64n + BigInt(ALPHABET.indexOf(char));
  return pk.toString();
}

/** The shortcode for a numeric id given as a decimal string. */
export function pkToShortcode(pk: string): string {
  if (!PK_RE.test(pk)) throw new ValidationError('A post id is made of digits only');
  let rest = BigInt(pk);
  if (rest === 0n) return ALPHABET[0];
  let code = '';
  for (; rest > 0n; rest /= 64n) code = ALPHABET[Number(rest % 64n)] + code;
  return code;
}
