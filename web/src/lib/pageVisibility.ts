// Whether anyone can see the page. What the app asks Instagram on a timer, or ahead of time, waits while nobody can
// (P52): another tab is in front, or the window is minimized.

/** Whether the page is out of sight. Never where there is no page at all (the tests). */
export const pageHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** Calls `onChange` each time the page is hidden or shows again; returns how to stop. Nothing where there is no page. */
export function onPageVisibility(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

/** Runs `run` now when the page is in sight, or else once, as soon as it shows again. Returns how to call it off. */
export function whenVisible(run: () => void): () => void {
  if (!pageHidden()) {
    run();
    return () => {};
  }
  const stop = onPageVisibility(() => {
    if (pageHidden()) return;
    stop();
    run();
  });
  return stop;
}
