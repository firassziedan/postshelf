// The browser's list of the addresses this page loaded (Resource Timing: `performance.getEntriesByType('resource')`).
// It names every thumbnail the page showed, `/api/posts/<id>/thumb`, and so which posts of the library it showed: a
// locked page keeps none of it (A12c).

/** How many entries the browser keeps by default: the Resource Timing spec's number, which Chrome keeps too. */
const RESOURCE_TIMING_BUFFER_SIZE = 250;

/** The browser's methods for the list, where it has them. */
const timings = (): Partial<Pick<Performance, 'clearResourceTimings' | 'setResourceTimingBufferSize'>> | undefined =>
  globalThis.performance;

/** Empties the list: the purge does, as the page locks. */
export function forgetResourceTimings(): void {
  timings()?.clearResourceTimings?.();
}

/**
 * A listener for the lock's view: while `lockedOut()` holds, the browser keeps no entries at all, and once the page is
 * open again it keeps its usual number. Only a change does anything: nothing while the page stays open, nor ever while
 * the lock is off. The purge has emptied the list just before the page locks, in the same run.
 *
 * Why no room for entries, rather than an observer that clears them as they come: an `<img>` thumbnail still loading
 * at the lock is not a `fetch`, so the purge cannot give it up, and the browser adds its entry once it has loaded.
 * With no room in the list, the spec has the browser drop that entry before any script sees it: it holds it aside,
 * fires `resourcetimingbufferfull`, and drops it when no listener has made room. So neither `getEntriesByType` nor an
 * observer registered with `buffered: true` on the locked page is given anything from before it registered. An
 * observer of ours would be told only after the entry was in the list, in a later task, and a script running in
 * between could read it.
 */
export function watchResourceTimings(lockedOut: () => boolean): () => void {
  let shut = false;
  return () => {
    if (lockedOut() === shut) return;
    shut = !shut;
    timings()?.setResourceTimingBufferSize?.(shut ? 0 : RESOURCE_TIMING_BUFFER_SIZE);
  };
}
