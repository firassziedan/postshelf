import type { PostKind } from '../../../shared/types.ts';
import { seededRandom } from './art.ts';
import { DEMO_ACCOUNTS, DEMO_FOLDERS, DEMO_LABELS, DEMO_NOTES } from './content.ts';
import type { DemoAccount } from './content.ts';

// The demo library as data, before anything is written: which posts, when they were saved, which are watched, removed,
// in the Trash, labelled, in folders or downloaded. Everything is drawn from one fixed seed and dated from one fixed
// "now", so every run plans exactly the same library and screenshots taken from it can be taken again.

/** The demo library's "now": 28 November 2026, 12:00 UTC (unix seconds). Saves go back about two years from here. */
export const DEMO_NOW = Date.UTC(2026, 10, 28, 12) / 1000;
const SEED = 20261128;
const DAY = 86_400;
/** How far back the oldest save goes, in days. */
const SPAN_DAYS = 730;
/** Posts that Instagram no longer shows (a later export left them out), and posts the user put in the Trash. */
const REMOVED = 5;
/** Share of the posts the user has watched. */
const WATCHED_SHARE = 0.4;
const TRASHED = 3;
/** Share of the other posts that are downloaded, besides the newest few, which always are (they open first). */
const DOWNLOADED_SHARE = 0.25;
const NEWEST_DOWNLOADED = 6;

export type DemoPost = {
  shortcode: string;
  account: DemoAccount;
  caption: string;
  hashtags: readonly string[];
  kind: PostKind;
  /** Instagram's media type: 1 photo, 2 video, 8 carousel. */
  mediaType: 1 | 2 | 8;
  carouselCount: number | null;
  durationS: number | null;
  savedAt: number;
  /** When it was posted on Instagram, some time before it was saved. */
  takenAt: number;
  watchedAt: number | null;
  removedAt: number | null;
  trashedAt: number | null;
  labels: string[];
  folders: string[];
  note: string;
  downloaded: boolean;
  /** Which of the two demo imports brought it in (0: the first, a year ago; 1: the recent one). */
  importIndex: 0 | 1;
};

/** The two exports the demo library was "imported" from: when each was committed. */
export const DEMO_IMPORTS = [
  { committedAt: DEMO_NOW - 420 * DAY, filenames: ['saved_posts.json'] },
  { committedAt: DEMO_NOW - DAY, filenames: ['saved_posts.json'] },
] as const;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * A made-up shortcode: `DEMO` and eight more characters. Twelve characters are one more than Instagram's own, so the
 * number it stands for is past 64 bits and can be no real post's.
 */
function shortcodeFrom(rnd: () => number, taken: Set<string>): string {
  for (;;) {
    let code = 'DEMO';
    for (let i = 0; i < 8; i++) code += CODE_ALPHABET[Math.floor(rnd() * CODE_ALPHABET.length)];
    if (!taken.has(code)) {
      taken.add(code);
      return code;
    }
  }
}

/** Picks `count` distinct items of `from` (fewer if it is shorter), in a seeded order. */
function pick<T>(rnd: () => number, from: T[], count: number): T[] {
  const pool = [...from];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out;
}

const VIDEO_THEMES = new Set(['music', 'fitness', 'travel']);

/** The whole demo library, oldest save first. */
export function planDemo(): DemoPost[] {
  const rnd = seededRandom(SEED);
  const codes = new Set<string>();

  // Every caption of every account is one post; shuffled, so that accounts interleave over time.
  const entries = DEMO_ACCOUNTS.flatMap((account) => account.captions.map((caption, index) => ({ account, caption, index })));
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }

  const posts = entries.map(({ account, caption: [text, tags], index }, i): DemoPost => {
    // Older saves are sparser, as in a real library: ages bunch up towards now. Mid-day UTC, so the saved day is the
    // same in every time zone from UTC-9 to UTC+9 (the app groups by local day).
    const u = (i + rnd() * 0.9) / entries.length;
    const ageDays = 1.5 + (SPAN_DAYS - 2) * (1 - u) ** 1.8;
    const day = Math.floor((DEMO_NOW - ageDays * DAY) / DAY) * DAY;
    const savedAt = Math.min(day + 9 * 3600 + Math.floor(rnd() * 6 * 3600), DEMO_IMPORTS[1].committedAt - 3600);
    const video = rnd() < account.reelShare;
    const kind: PostKind = !video ? 'post' : VIDEO_THEMES.has(account.theme) && rnd() < 0.15 ? 'tv' : 'reel';
    const carousel = kind === 'post' && rnd() < 0.4;
    const note = DEMO_NOTES.find((n) => n.username === account.username && n.caption === index)?.note ?? '';
    return {
      shortcode: shortcodeFrom(rnd, codes),
      account,
      caption: `${text}\n\n${tags.map((tag) => `#${tag}`).join(' ')}`,
      hashtags: tags,
      kind,
      mediaType: video ? 2 : carousel ? 8 : 1,
      carouselCount: carousel ? 2 + Math.floor(rnd() * 5) : null,
      durationS: !video ? null : kind === 'tv' ? 120 + Math.floor(rnd() * 780) : 6 + Math.floor(rnd() * 85),
      savedAt,
      takenAt: savedAt - 3600 - Math.floor(rnd() ** 2 * 90 * DAY),
      watchedAt: null,
      removedAt: null,
      trashedAt: null,
      labels: DEMO_LABELS.filter((l) => l.themes.includes(account.theme) && rnd() < l.share).map((l) => l.name),
      folders: [],
      note,
      downloaded: false,
      importIndex: savedAt < DEMO_IMPORTS[0].committedAt ? 0 : 1,
    };
  });
  posts.sort((a, b) => a.savedAt - b.savedAt);

  // 40% watched, older posts more often than new ones (a seeded score that grows with age); watched some days after
  // being saved.
  const scores = posts.map((_, i) => ({ i, score: rnd() * (0.25 + (1 - i / posts.length)) }));
  scores.sort((x, y) => y.score - x.score);
  for (const { i } of scores.slice(0, Math.round(posts.length * WATCHED_SHARE)))
    posts[i].watchedAt = Math.min(posts[i].savedAt + Math.floor((0.2 + rnd() * 20) * DAY), DEMO_NOW - 3600);

  // Removed from Instagram: older posts that the recent export no longer had. In the Trash: a few unwatched ones.
  const older = posts.slice(0, Math.floor(posts.length * 0.7));
  for (const post of pick(rnd, older, REMOVED)) post.removedAt = DEMO_IMPORTS[1].committedAt;
  const trashable = posts.filter((p) => p.removedAt === null && p.watchedAt === null && p.note === '');
  for (const post of pick(rnd, trashable, TRASHED)) post.trashedAt = DEMO_NOW - Math.floor((1 + rnd() * 10) * DAY);

  // Folders: Watch later holds unwatched videos; the others posts of their themes.
  for (const post of posts) {
    if (post.trashedAt !== null) continue;
    for (const folder of DEMO_FOLDERS) {
      const themed = folder.themes === 'any' || folder.themes.includes(post.account.theme);
      const fits = folder.reelsOnly ? post.mediaType === 2 && post.watchedAt === null : true;
      if (themed && fits && rnd() < folder.share) post.folders.push(folder.name);
    }
  }

  // Downloaded: the newest few, and a share of the rest; never a removed or trashed post.
  const keepable = posts.filter((p) => p.removedAt === null && p.trashedAt === null);
  keepable.forEach((post, i) => {
    post.downloaded = i >= keepable.length - NEWEST_DOWNLOADED || rnd() < DOWNLOADED_SHARE;
  });
  return posts;
}
