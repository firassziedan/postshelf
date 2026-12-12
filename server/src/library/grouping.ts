import type { LibraryGroup, LibrarySort, PostGroup, PostIds } from '../../../shared/types.ts';
import { ValidationError } from './errors.ts';

// Group by (G1-G3 of docs/superpowers/plans/2026-10-29-grouping.md): a list's ids put in group order, the list's own
// sort kept inside each group, and the groups' keys, labels, counts and starts. Pure functions over the rows the ids
// query reads (one value per post, see GROUP_VALUE), so that 72,000 posts are one SQL read and one pass here.

export type GroupedBy = Exclude<LibraryGroup, 'none'>;

/** A post of the list, in the list's sort order, with the one value its grouping needs (see GROUP_VALUE). */
export type GroupRow = { id: number; value: string | number | null };

/** `timeZone`: an IANA name (anything else reads as UTC); `now`: epoch ms, for Today, Yesterday, This week, this year. */
export type GroupOptions = { timeZone: string; now: number };

/** The SQL expression for each grouping's value, read with the id from `posts`. */
export const GROUP_VALUE: Record<GroupedBy, string> = {
  saved_day: 'posts.saved_at',
  saved_week: 'posts.saved_at',
  saved_month: 'posts.saved_at',
  saved_year: 'posts.saved_at',
  posted_month: 'posts.taken_at',
  posted_year: 'posts.taken_at',
  account: 'posts.owner_username',
  type: 'posts.kind',
  watched: 'posts.watched_at IS NOT NULL',
  // Removed wins over downloaded: a post gone from Instagram is first of all that.
  status: `CASE WHEN posts.removed_at IS NOT NULL THEN 'removed'
    WHEN posts.download_state = 'done' THEN 'downloaded' ELSE 'not_downloaded' END`,
};

/** The key of posts with no value: not synced yet (no posting date) or no account. Always the last group. */
const NONE = '';
const UTC = 'UTC';
const MAX_TIME_ZONE_LENGTH = 64;
const DAY_S = 86_400;

/** The time zone `raw` names when it is one this runtime knows; UTC otherwise (missing, invalid or too long). */
export function resolveTimeZone(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_TIME_ZONE_LENGTH) return UTC;
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    return UTC;
  }
}

/**
 * The local calendar day (days since 1970-01-01) of a unix time in `timeZone`. The zone's offset is read once per UTC
 * day and reused for the whole day when it is the same at both its ends; on a day the clocks change it is read per
 * post. One Intl formatter serves the request.
 */
function localDayIn(timeZone: string): (seconds: number) => number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const offsetAt = (seconds: number): number => {
    const part: Record<string, number> = {};
    for (const { type, value } of format.formatToParts(seconds * 1000)) part[type] = Number(value);
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) / 1000 - seconds;
  };
  const dayOffsets = new Map<number, number | null>();
  return (seconds) => {
    const utcDay = Math.floor(seconds / DAY_S);
    let offset = dayOffsets.get(utcDay);
    if (offset === undefined) {
      const start = offsetAt(utcDay * DAY_S);
      offset = start === offsetAt((utcDay + 1) * DAY_S) ? start : null;
      dayOffsets.set(utcDay, offset);
    }
    return Math.floor((seconds + (offset ?? offsetAt(seconds))) / DAY_S);
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const dateOf = (day: number) => new Date(day * DAY_S * 1000);
const ymd = (day: number) => {
  const d = dateOf(day);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
/** The Monday that starts the week of `day`. */
const mondayOf = (day: number) => day - ((dateOf(day).getUTCDay() + 6) % 7);
/** The local day a date key (`2026-10-27`, `2026-10`, `2026`) starts on. */
const dayOfKey = (key: string) => {
  const [year, month = 1, day = 1] = key.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 1000 / DAY_S;
};

const DATE_GROUPS = ['saved_day', 'saved_week', 'saved_month', 'saved_year', 'posted_month', 'posted_year'] as const;
type DateGroup = (typeof DATE_GROUPS)[number];
const isDateGroup = (group: GroupedBy): group is DateGroup => (DATE_GROUPS as readonly string[]).includes(group);

const PERIOD_KEY: Record<DateGroup, (day: number) => string> = {
  saved_day: ymd,
  saved_week: (day) => ymd(mondayOf(day)),
  saved_month: (day) => ymd(day).slice(0, 7),
  saved_year: (day) => ymd(day).slice(0, 4),
  posted_month: (day) => ymd(day).slice(0, 7),
  posted_year: (day) => ymd(day).slice(0, 4),
};

/** Labels for date keys, `en-GB` style, formatters made once per call. Keys are local dates, so they format in UTC. */
function dateLabeler(group: DateGroup, today: number): (key: string) => string {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: UTC, ...options });
  const at = (key: string) => dayOfKey(key) * DAY_S * 1000;
  if (group === 'saved_day') {
    const dayParts = format({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const thisYear = ymd(today).slice(0, 4);
    return (key) => {
      if (key === ymd(today)) return 'Today';
      if (key === ymd(today - 1)) return 'Yesterday';
      const kept = key.slice(0, 4) === thisYear ? ['weekday', 'day', 'month'] : ['weekday', 'day', 'month', 'year'];
      return dayParts
        .formatToParts(at(key))
        .filter((p) => kept.includes(p.type))
        .map((p) => p.value)
        .join(' ');
    };
  }
  if (group === 'saved_week') {
    const date = format({ day: 'numeric', month: 'short', year: 'numeric' });
    const thisWeek = mondayOf(today);
    return (key) => {
      if (key === ymd(thisWeek)) return 'This week';
      if (key === ymd(thisWeek - 7)) return 'Last week';
      return `Week of ${date.format(at(key))}`;
    };
  }
  if (group === 'saved_month' || group === 'posted_month') {
    const month = format({ month: 'long', year: 'numeric' });
    return (key) => month.format(at(key));
  }
  return (key) => key;
}

/** Groups in a fixed order: their keys in that order, and their labels. */
const FIXED: Record<'type' | 'watched' | 'status', [string, string][]> = {
  type: [['reel', 'Reels'], ['post', 'Posts'], ['tv', 'IGTV']],
  watched: [['unwatched', 'Unwatched'], ['watched', 'Watched']],
  status: [['removed', 'Removed from Instagram'], ['downloaded', 'Downloaded'], ['not_downloaded', 'Not downloaded']],
};

type Bucket = { key: string; label: string; ids: number[] };
/** How a grouping keys a row, labels a key (from its group's first value) and orders the keys. */
type Plan = {
  keyOf(value: GroupRow['value']): string;
  label(key: string, first: GroupRow['value']): string;
  compare(a: string, b: string): number;
};

/** The plan of a grouping (missing values last). */
function plan(group: GroupedBy, sort: LibrarySort, { timeZone, now }: GroupOptions): Plan {
  const last = (compare: (a: string, b: string) => number) => (a: string, b: string) =>
    a === NONE || b === NONE ? Number(a === NONE) - Number(b === NONE) : compare(a, b);
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  if (isDateGroup(group)) {
    const localDay = localDayIn(resolveTimeZone(timeZone));
    const period = PERIOD_KEY[group];
    const keys = new Map<number, string>();
    const keyOf = (value: GroupRow['value']): string => {
      if (typeof value !== 'number') return NONE;
      const day = localDay(value);
      let key = keys.get(day);
      if (key === undefined) keys.set(day, (key = period(day)));
      return key;
    };
    const label = dateLabeler(group, localDay(Math.floor(now / 1000)));
    // Oldest saved puts the oldest group first; Newest saved and Account A-Z the newest.
    const direction = sort === 'saved_asc' ? 1 : -1;
    return {
      keyOf,
      label: (key) => (key === NONE ? 'Not synced yet' : label(key)),
      compare: last((a, b) => direction * byText(a, b)),
    };
  }
  if (group === 'account') {
    return {
      keyOf: (value) => (typeof value === 'string' ? value.toLowerCase() : NONE),
      label: (key, first) => (key === NONE ? 'Unknown account' : `@${String(first)}`),
      compare: last(byText),
    };
  }
  const fixed = FIXED[group];
  const rank = new Map(fixed.map(([key], i) => [key, i]));
  const labels = new Map(fixed);
  return {
    keyOf: group === 'watched' ? (value) => (value ? 'watched' : 'unwatched') : (value) => String(value),
    label: (key) => labels.get(key) ?? key,
    compare: (a, b) => (rank.get(a) ?? fixed.length) - (rank.get(b) ?? fixed.length),
  };
}

/**
 * `rows` (the list in its sort order) in group order, the sort kept inside each group, and the groups that have posts:
 * - dates in `timeZone`, weeks from Monday; their groups newest first, but oldest first when the sort is `saved_asc`;
 *   posts with no posting date last ("Not synced yet");
 * - accounts A-Z ignoring case, posts with no account last ("Unknown account");
 * - types, watched and status in their fixed order.
 */
export function groupRows(
  rows: readonly GroupRow[],
  group: GroupedBy,
  sort: LibrarySort,
  options: GroupOptions,
): Required<PostIds> {
  if (!Object.hasOwn(GROUP_VALUE, group)) throw new ValidationError(`Unknown grouping: ${String(group)}`);
  const { keyOf, label, compare } = plan(group, sort, options);
  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    const key = keyOf(row.value);
    let bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, (bucket = { key, label: label(key, row.value), ids: [] }));
    bucket.ids.push(row.id);
  }
  const ordered = [...buckets.values()].sort((a, b) => compare(a.key, b.key));
  const ids: number[] = [];
  const groups: PostGroup[] = [];
  for (const { key, label: name, ids: members } of ordered) {
    groups.push({ key, label: name, count: members.length, start: ids.length });
    for (const id of members) ids.push(id);
  }
  return { ids, groups };
}
