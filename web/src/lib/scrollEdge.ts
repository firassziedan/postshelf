/** What `moreAtEnd` reads of a sideways scroller (an element's own fields). */
export type SidewaysScroll = { scrollLeft: number; scrollWidth: number; clientWidth: number };

/**
 * Whether a sideways scroller has content past its end edge (the right, or the left in a right-to-left page), so the
 * edge should fade to say it scrolls. In a right-to-left page `scrollLeft` runs from 0 down to negative numbers, so
 * the distance scrolled is its size either way. A pixel of slack, for the fractions a zoomed page rounds.
 */
export const moreAtEnd = ({ scrollLeft, scrollWidth, clientWidth }: SidewaysScroll): boolean =>
  Math.abs(scrollLeft) + clientWidth < scrollWidth - 1;
