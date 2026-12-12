// Pure DOM look-ups for keyboard focus, shared by the popovers, the filters sheet, the post popup and the shortcut
// keys. They live here, not in a component file, so a state hook can use them without depending on a component.

const CONTROLS = 'button, input, select, textarea, a[href], iframe, video[controls]';

/**
 * What Tab can reach inside `root`, in order (a player's frame and video included: their controls are inside them).
 * A control that is not drawn (`display: none` on it or a parent, such as the phone's thumb bar on a Mac) is left out:
 * focus cannot land on it, so a focus trap that wrapped to it would let Tab leave the trap.
 */
export const tabbable = (root: HTMLElement | null): HTMLElement[] =>
  Array.from(root?.querySelectorAll<HTMLElement>(CONTROLS) ?? []).filter(
    (el) => !el.matches(':disabled') && el.tabIndex >= 0 && el.getClientRects().length > 0,
  );

/** The button of the label or folder picker that is open inside `root`, if one is (a picker is a popover on `document.body`). */
export const openPickerButton = (root: HTMLElement | null): HTMLElement | null =>
  root?.querySelector<HTMLElement>('[aria-haspopup="dialog"][aria-expanded="true"]') ?? null;
