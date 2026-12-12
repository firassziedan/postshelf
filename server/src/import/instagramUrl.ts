import type { PostKind } from '../../../shared/types.ts';

const PATH_RE = /^\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/;
const KINDS: Record<string, PostKind> = { p: 'post', reel: 'reel', reels: 'reel', tv: 'tv' };
// Newer Instagram URLs append a 28-character token to the short post id.
const TOKEN_LENGTH = 28;

/** The short post id the library keys posts by: a long code (with the token) loses its last 28 characters. */
export const canonicalShortcode = (code: string): string =>
  code.length > TOKEN_LENGTH ? code.slice(0, -TOKEN_LENGTH) : code;

export function parseInstagramUrl(
  url: string,
): { shortcode: string; shortcodeRaw: string; kind: PostKind; url: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null;
  if (parsed.hostname !== 'instagram.com' && parsed.hostname !== 'www.instagram.com') return null;
  const match = PATH_RE.exec(parsed.pathname);
  if (!match) return null;
  const segment = match[1];
  const shortcodeRaw = match[2];
  return {
    shortcode: canonicalShortcode(shortcodeRaw),
    shortcodeRaw,
    kind: KINDS[segment],
    url: `https://www.instagram.com/${segment}/${shortcodeRaw}/`,
  };
}
