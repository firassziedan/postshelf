// The rules of the player's carousel, apart from the component so they can be tested.

/** How far a pointer must travel across, in CSS pixels, for a swipe to change the slide. */
export const SWIPE_MIN_PX = 40;

/**
 * The slide whose end marks the post watched: its last video, in carousel order. Null for a post of photos only,
 * which is never marked by itself.
 */
export function lastVideoIndex(items: readonly { type: 'image' | 'video' }[]): number | null {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].type === 'video') return i;
  return null;
}

/** The slide a step of `delta` from `index` lands on, among `count`: the ends do not wrap round. */
export const stepIndex = (index: number, delta: number, count: number): number =>
  Math.min(Math.max(index + delta, 0), Math.max(count - 1, 0));

/**
 * What a pointer that moved `dx`, `dy` between going down and coming up does: 1 shows the next slide (a swipe to the
 * left), -1 the previous one (to the right), and 0 nothing. It must go at least `SWIPE_MIN_PX` across, and further
 * across than up or down (which is a scroll).
 */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
