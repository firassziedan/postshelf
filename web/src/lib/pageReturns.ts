// When the page goes out of sight and shows again, apart from React so that its wiring can be tested with plain
// EventTargets standing in for the document and the window.

/** What is listened to: the document (whether it is in sight) and the window (the back/forward cache). */
export type PageEvents = {
  doc: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  win: EventTarget;
};

/**
 * Calls `hide` as the page goes out of sight (another tab in front, the window minimized) or is left (`pagehide`,
 * also when it goes into the back/forward cache), and `show` as it shows again: in sight again, or restored from that
 * cache (`pageshow` with `persisted`; a page loaded afresh is not shown again). Returns how to stop (A14).
 */
export function watchReturns({ doc, win }: PageEvents, { hide, show }: { hide: () => void; show: () => void }): () => void {
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') hide();
    else show();
  };
  const onPageShow = (e: Event) => {
    if ((e as PageTransitionEvent).persisted) show();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('pagehide', hide);
  win.addEventListener('pageshow', onPageShow);
  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('pagehide', hide);
    win.removeEventListener('pageshow', onPageShow);
  };
}
