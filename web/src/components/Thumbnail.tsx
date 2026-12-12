import { useState } from 'react';
import type { PostCard } from '../../../shared/types.ts';
import { thumbSrc } from '../lib/thumb.ts';

/**
 * A post's saved thumbnail, laid over whatever stands in for it (the owner's gradient): nothing while the post has
 * none, or when that version failed to load, so the stand-in shows instead. A new version (a `cards` event) is tried
 * again. It is decoration (`alt=""`): the tile or row says what the post is in text.
 *
 * Not `loading="lazy"`: only the rows in view and the virtualizer's overscan are in the page, so that already bounds
 * what loads, and a lazy image inside the list's own scroller starts only as it scrolls into the box (in Safari
 * especially), so the overscan rows would get no head start and the pictures would pop in late.
 */
export function Thumbnail({ post, className }: { post: Pick<PostCard, 'id' | 'thumbVersion'>; className: string }) {
  const [failed, setFailed] = useState<number | null>(null);
  const src = thumbSrc(post);
  if (src === null || failed === post.thumbVersion) return null;
  return (
    <img
      src={src}
      alt=""
      decoding="async"
      draggable={false}
      onError={() => setFailed(post.thumbVersion)}
      className={className}
    />
  );
}
