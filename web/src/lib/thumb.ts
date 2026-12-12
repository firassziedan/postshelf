import type { PostCard } from '../../../shared/types.ts';

/**
 * Where a post's thumbnail is served, or null while it has none. The version is part of the URL, so the server can
 * let the browser keep each image for good: a new thumbnail comes with a new version, and so with a new URL. The post
 * is named by its library id, never its Instagram code (A19a): a URL the page loaded can outlive a lock where no
 * script clears it, as Chrome's Largest Contentful Paint entries keep the image's URL.
 */
export function thumbSrc(post: Pick<PostCard, 'id' | 'thumbVersion'>): string | null {
  if (post.thumbVersion === null) return null;
  return `/api/posts/${post.id}/thumb?v=${post.thumbVersion}`;
}
