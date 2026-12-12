/** A Tab this recent explains a focus that moved into the frame: the keyboard put it there. */
export const TAB_WINDOW_MS = 400;

/**
 * Whether the keyboard is to be taken back from the embedded player after the window lost focus: only when
 * the frame has it, the pointer is over the frame (`frameHovered`, see {@link pointerWentIntoFrame}), the
 * user did not just Tab into it, and the window did not lose focus altogether.
 *
 * A click in the frame lands with the pointer over it; VoiceOver or Tab moving focus in does not, and that
 * focus is the user's to keep, so it is left alone. `documentHasFocus` is `document.hasFocus()`, which stays
 * true while the focus is inside the frame and turns false when the window itself loses it (Alt-Tab, another
 * application), where handing focus back would pull it away from the player the user tabbed into.
 */
export function shouldTakeKeyboardBack(state: {
  frameHasFocus: boolean;
  msSinceTab: number;
  documentHasFocus: boolean;
  frameHovered: boolean;
}): boolean {
  return state.frameHasFocus && state.frameHovered && state.documentHasFocus && state.msSinceTab > TAB_WINDOW_MS;
}

/** How far outside the frame (CSS px) the last place the page saw the pointer may be for it to count as over the frame. */
export const FRAME_REACH_PX = 96;

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

/**
 * Whether the pointer is in the frame, judged by where the page last saw it (`pointer`, from its own pointer
 * events; null when it never has). The frame's `:hover` is not enough: Instagram's page runs in another
 * process, and from the moment the pointer enters it the browser tells this page nothing more about the
 * pointer, no "left" for what it was over before and no hover for the frame. So the last place the page saw
 * the pointer is just outside the frame it went into (a quick flick leaves a few dozen pixels), and `reach`
 * allows for that.
 */
export function pointerWentIntoFrame(frame: Box, pointer: Point | null, reach = FRAME_REACH_PX): boolean {
  return (
    pointer !== null &&
    pointer.x >= frame.left - reach &&
    pointer.x <= frame.right + reach &&
    pointer.y >= frame.top - reach &&
    pointer.y <= frame.bottom + reach
  );
}
