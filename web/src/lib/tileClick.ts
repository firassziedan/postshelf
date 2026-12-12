/** What a click on a grid tile (outside its buttons) does. */
export type TileClick = 'open' | 'toggle' | 'range';

/**
 * Whether a click on a tile opens its post, ticks or unticks it, or ticks a range up to it. While no post is ticked a
 * tile is a plain link: every click opens the post (⌘-click and Shift-click as the browser does them). Once one is
 * ticked the grid is picking posts, as a photo library is, and a click or tap on a tile ticks it, Shift-click the posts
 * from the one ticked last; ⌘ or Ctrl still open the post in a new tab, which is never what ticking means.
 */
export function tileClick(e: { selecting: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): TileClick {
  if (!e.selecting || e.metaKey || e.ctrlKey) return 'open';
  return e.shiftKey ? 'range' : 'toggle';
}
