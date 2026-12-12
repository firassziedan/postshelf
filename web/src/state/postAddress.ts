import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { PostDetail } from '../../../shared/types.ts';
import { postOptions } from '../api/hooks.ts';
import { canonicalPostLink } from '../lib/libraryLink.ts';

/**
 * What the post popup reads for its route's key (`/p/:postKey`), as the key stands: the library id every link builds
 * (A19), or a shortcode from an old link or bookmark, or an Instagram path pasted after the dashboard's address. The
 * server reads a key as an id first, then as a shortcode, so both open the post.
 */
export const popupPostOptions = (postKey: string) => postOptions(postKey);

/**
 * The popup as `moveToIdAddress` sees it: its route's key, the post loaded for it, the address's search string, and
 * whether it is closing.
 */
export type PopupAddress = { postKey: string; loaded: PostDetail | undefined; search: string; closing: boolean };

/** What `moveToIdAddress` acts with: the query client the popup reads from, and the router's `navigate`. */
export type AddressMover = {
  qc: QueryClient;
  navigate: (to: { pathname: string; search: string }, options: { replace: true }) => void;
};

/**
 * Moves a post opened at its shortcode to its id once it has loaded: its history entry is replaced, search and all, so
 * the browser's history keeps no Instagram post code for it (A19). Its details are put under the id first, the key the
 * popup reads next, so the post stays on screen rather than loading again.
 *
 * Nothing happens before the post has loaded, once the address is its id, or while the popup is closing: the new
 * location would make it closable again, and a second Escape could then step out of the app.
 */
export function moveToIdAddress(
  { postKey, loaded, search, closing }: PopupAddress,
  { qc, navigate }: AddressMover,
): void {
  if (!loaded || closing) return;
  const to = canonicalPostLink(postKey, loaded, search);
  if (!to) return;
  qc.setQueryData(postOptions(loaded.id).queryKey, loaded);
  navigate(to, { replace: true });
}

/**
 * The post popup's post, for its route's key (`/p/:postKey`): read as the key stands (see popupPostOptions), and moved
 * to its id address once it has loaded when it was opened at a shortcode (see moveToIdAddress). `closing` is the
 * popup's own guard against leaving twice, read as the move runs: call this after the effect that resets it, so a new
 * location has made the popup closable again by then.
 */
export function usePopupPost(postKey: string, closing: RefObject<boolean>) {
  const post = useQuery(popupPostOptions(postKey));
  const loaded = post.data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { search } = useLocation();
  useEffect(() => {
    moveToIdAddress({ postKey, loaded, search, closing: closing.current }, { qc, navigate });
  }, [qc, navigate, postKey, loaded, search, closing]);
  return post;
}
