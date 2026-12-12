import { useEffect } from 'react';
import type { RefObject } from 'react';

/** Scrolls the library so that the post at this position (0-based, in the order of the list) is in view. */
export type RevealPost = (index: number) => void;

/** Where the library on screen says how to do that, for the post popup to ask for it. Empty while none is shown. */
export type RevealRef = RefObject<RevealPost | null>;

/** For the grid or list: says how to reveal a post for as long as it is shown. */
export function useRegisterReveal(ref: RevealRef, reveal: RevealPost): void {
  useEffect(() => {
    ref.current = reveal;
    return () => {
      if (ref.current === reveal) ref.current = null;
    };
  }, [ref, reveal]);
}
