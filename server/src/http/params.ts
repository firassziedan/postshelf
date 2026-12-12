import { ValidationError } from '../library/errors.ts';

const POSITIVE_INT = /^[1-9]\d{0,14}$/;

/**
 * A route id: a whole number of 1 or more. Checked before it reaches SQL, where a string would silently
 * match nothing instead of failing.
 */
export function idParam(value: string, what: string): number {
  if (!POSITIVE_INT.test(value)) throw new ValidationError(`${what} must be a positive whole number`);
  return Number(value);
}

/** True when a post key from the URL is a numeric id rather than a shortcode. */
export const isIdLike = (value: string): boolean => POSITIVE_INT.test(value);
