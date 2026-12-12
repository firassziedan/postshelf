// The date inputs hold "YYYY-MM-DD" in the viewer's calendar; the library query holds unix seconds.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local midnight at the start of `value`, as unix seconds. Null for an empty or impossible date. */
export function startOfDay(value: string): number | null {
  return localDay(value, 0);
}

/**
 * The last second of the local day `value`, so a "to" date includes that whole day. It is worked out as
 * the start of the next day minus one second, which stays right on days that are 23 or 25 hours long.
 */
export function endOfDay(value: string): number | null {
  const next = localDay(value, 1);
  return next === null ? null : next - 1;
}

/** The local calendar day that unix seconds `seconds` fall on, as a date input's value ("" for none). */
export function dateInputValue(seconds: number | null): string {
  if (seconds === null) return '';
  const date = new Date(seconds * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function localDay(value: string, plusDays: number): number | null {
  const match = DAY.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day + plusDays);
  // `new Date(2026, 1, 30)` rolls over to March 2: refuse days that do not exist.
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
  return Math.floor(date.getTime() / 1000);
}

/**
 * One formatter for every list row's saved date, made once: `toLocaleDateString` with options builds a new one on each
 * call, some 70 times the cost, for every row that mounts. The locale and the time zone are read when the page loads
 * (a change to either needs a reload, as it did for the rows already on screen).
 */
const SAVED_DATE = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** The day unix seconds `seconds` fall on, short and in the viewer's locale: "Nov 14, 2023". */
export const savedDateLabel = (seconds: number): string => SAVED_DATE.format(seconds * 1000);

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'always' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/**
 * How long ago `thenMs` was at `nowMs` (both in ms), in the largest whole unit: "2 days ago", "1 hour ago", or "just
 * now" under a minute (and for a moment a clock a little ahead puts in the future). In English, like the sentences it
 * goes in.
 */
export function timeAgo(thenMs: number, nowMs: number): string {
  const elapsed = nowMs - thenMs;
  for (const [unit, ms] of UNITS) if (elapsed >= ms) return RELATIVE.format(-Math.floor(elapsed / ms), unit);
  return 'just now';
}
