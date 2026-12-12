// The password lock's veil shutting out the rest of the page (A14), apart from React so that it can be tested with
// small stand-ins for the elements and the MutationObserver.

/** What the sweep needs of an element: whether it holds the veil, and its `inert` attribute. */
export type Shuttable<V> = {
  contains(other: V): boolean;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
};

/** Where the focus is (`active`), and how to give it to the veil (`back`). */
export type VeilFocus<V> = { active: () => V | null; back: () => void };

/**
 * Makes every child of `body` inert but the one holding `veil`: those there now, and those added while the veil is up
 * (`observe` calls back as the body's children change: browser Back to a post mounts its popup under the veil). A child
 * it makes inert while the focus is inside it would leave the focus nowhere: `focus.back()` gives it to the veil (the
 * popup takes the focus as it mounts, before the sweep hears of it). Returns how to lift the veil: the watching stops,
 * and `inert` comes off only what this made inert, never what was inert already.
 */
export function shutOut<V, B extends { readonly children: Iterable<Shuttable<V>> }>(
  body: B,
  veil: V,
  observe: (body: B, changed: () => void) => () => void,
  focus?: VeilFocus<V>,
): () => void {
  const shut: Shuttable<V>[] = [];
  const sweep = () => {
    const active = focus?.active() ?? null;
    let tookFocus = false;
    for (const el of body.children) {
      if (el.contains(veil) || el.hasAttribute('inert')) continue;
      el.setAttribute('inert', '');
      shut.push(el);
      if (active !== null && el.contains(active)) tookFocus = true;
    }
    if (tookFocus) focus?.back();
  };
  sweep();
  const stop = observe(body, sweep);
  return () => {
    stop();
    for (const el of shut) el.removeAttribute('inert');
  };
}

/** Calls `changed` each time children are added to `node` or taken from it, until the function returned is called. */
export function watchChildren(node: Node, changed: () => void): () => void {
  const watcher = new MutationObserver(changed);
  watcher.observe(node, { childList: true });
  return () => watcher.disconnect();
}

/** Whether `el` is out of use: under something inert, such as what the veil shuts out. */
export const isShutOut = (el: { closest(selectors: string): unknown } | null): boolean => el?.closest('[inert]') != null;
