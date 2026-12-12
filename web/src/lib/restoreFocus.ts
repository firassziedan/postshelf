import type { PostCard } from '../../../shared/types.ts';
import { postLink } from './libraryLink.ts';

/** The tile or row link that opens this post (at its id, A19), if it is on the page. */
export function linkTo(post: Pick<PostCard, 'id'>): HTMLElement | null {
  const path = postLink(post, '').pathname;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="/p/"]'))
    if (link.pathname === path) return link;
  return null;
}

/** How long to wait for a tile that is being scrolled into view: by the clock, so a slow screen does not shorten it. */
const WAIT_MS = 1500;

const mainArea = () => document.querySelector<HTMLElement>('main');

/**
 * Puts keyboard focus back in the library after the post popup has closed: on the tile or row of `post`, or on
 * the page's main area when that is not on the page (or `post` is null).
 *
 * `reveal` scrolls the list so that the post is in view. Pass it when the popup moved on from the post it
 * was opened with: that post's tile or row may be far from the screen, in which case it appears a moment
 * after the scroll (and its cards may still have to be fetched), so this waits for it for about a second and a half.
 * It gives up quietly if the user has put focus somewhere else meanwhile.
 */
export function restoreFocus(post: Pick<PostCard, 'id'> | null, reveal?: () => void): void {
  reveal?.();
  const link = post === null ? null : linkTo(post);
  if (link || !reveal) {
    (link ?? mainArea())?.focus({ preventScroll: true });
    return;
  }
  const deadline = performance.now() + WAIT_MS;
  const attempt = () => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== mainArea()) return;
    const found = post === null ? null : linkTo(post);
    if (found) found.focus({ preventScroll: true });
    else if (performance.now() < deadline) requestAnimationFrame(attempt);
    else mainArea()?.focus({ preventScroll: true });
  };
  requestAnimationFrame(attempt);
}
