import type { PostKind } from '../../../shared/types.ts';

const kind = (icon: string, name: string) => ({ icon, name, badge: `${icon} ${name}` });

/** How each kind of post is shown: its icon and name, and the two together as a badge ("▶ Reel"). */
export const POST_KIND: Record<PostKind, { icon: string; name: string; badge: string }> = {
  reel: kind('▶', 'Reel'),
  post: kind('▦', 'Post'),
  tv: kind('▶', 'IGTV'),
};
