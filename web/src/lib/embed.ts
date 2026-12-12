import type { PostKind } from '../../../shared/types.ts';

/**
 * The address of Instagram's official embedded player for a post: the page Instagram offers for putting a post
 * on another site. It is loaded by the browser (never by the server) and shows public posts without a login.
 * Posts use the `p` segment; reels and IGTV videos use their own.
 */
export const embedUrl = (kind: PostKind, shortcode: string): string =>
  `https://www.instagram.com/${kind === 'post' ? 'p' : kind}/${encodeURIComponent(shortcode)}/embed/`;
