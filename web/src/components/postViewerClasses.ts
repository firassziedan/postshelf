// The class lists of the post popup and of Triage, which show one post the same way: a pinned header, the media, and
// the details beside it (from 900 px) or under it. Kept here so a test can hold them to the phone rulings.
//
// On a phone (below `md`, M2) the box under the header is one page that scrolls: the media at full width and 70% of the
// screen's height, then the details at their own height (and Triage's Up next after them), rather than a fixed player
// over a thin strip of details. The edges pad by the safe areas (M4): the frame its sides, the header its top, and the
// thumb bar under the page (ViewerActionBar, M5) its bottom, so nothing sits under the notch or the home bar. The insets
// are physical (left, right), so these are `pl`/`pr` and go on a box with no padding of its own. Every phone class is
// `max-md:`; at `md` and up the lists are what they were, but for the sides' insets again on a touch screen
// (`pointer-coarse:`): an iPhone turned sideways is 844 px wide or more, so it gets the desktop layout, with the
// Dynamic Island at one side. On a Mac `env()` is 0, so nothing moves there.

/** The popup's window: full screen below 900 px, centered from there up. */
export const POPUP_FRAME =
  'relative flex size-full flex-col overflow-hidden bg-surface text-fg outline-none! min-[900px]:h-[min(90vh,900px)] min-[900px]:w-[95vw] min-[900px]:max-w-[1100px] min-[900px]:rounded-2xl min-[900px]:border min-[900px]:border-line min-[900px]:shadow-float motion-safe:animate-popup-in max-md:pl-[env(safe-area-inset-left)] max-md:pr-[env(safe-area-inset-right)] pointer-coarse:pl-[env(safe-area-inset-left)] pointer-coarse:pr-[env(safe-area-inset-right)]';
/**
 * The popup's header (kind, @owner, Prev/Next, Open on Instagram, close): outside the page that scrolls, so pinned. On a
 * touch screen its 32 px buttons are 12 px apart, so their 44 px hit areas meet without overlapping.
 */
export const POPUP_HEADER =
  'flex shrink-0 items-center gap-2 border-b border-line ps-4 pe-2 py-2 max-md:pt-[calc(0.5rem+env(safe-area-inset-top))] pointer-coarse:gap-3';
/** Open on Instagram and close, in the popup's header: 44×44 px to tap on a touch screen (see `tap-target`). */
export const HEADER_ACTION =
  'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg text-lg leading-none text-muted hover:bg-raised hover:text-fg tap-target';
/** Under the popup's header: the media and the details, side by side from 900 px; the page that scrolls on a phone. */
export const POPUP_BODY =
  'flex min-h-0 flex-1 flex-col min-[900px]:flex-row max-md:overflow-y-auto max-md:overscroll-contain';
/** Where the popup's post plays. */
export const POPUP_MEDIA =
  'h-[60vh] shrink-0 bg-black text-white min-[900px]:h-auto min-[900px]:min-w-0 min-[900px]:flex-1 max-md:h-[70dvh]';
/** The details, note, labels and folders: a column of their own that scrolls, or on a phone part of the page. */
export const DETAILS =
  'min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line p-4 min-[900px]:w-[400px] min-[900px]:flex-none min-[900px]:border-s min-[900px]:border-t-0 max-md:flex-none max-md:overflow-visible';

/** Triage's page. */
export const TRIAGE_ROOT =
  'flex h-dvh flex-col bg-canvas text-fg outline-none! max-md:pl-[env(safe-area-inset-left)] max-md:pr-[env(safe-area-inset-right)] pointer-coarse:pl-[env(safe-area-inset-left)] pointer-coarse:pr-[env(safe-area-inset-right)]';
/** Triage's header (Library, the list's name, Prev/Next, Open on Instagram, the keys), pinned. */
export const TRIAGE_HEADER =
  'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface ps-2 pe-3 py-2 max-md:pt-[calc(0.5rem+env(safe-area-inset-top))]';
/** Library and Open on Instagram, in Triage's header. */
export const TRIAGE_HEADER_LINK =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg ps-2 pe-2 text-sm text-muted hover:bg-raised hover:text-fg tap-target';
/** Under Triage's header: the post, then Up next; the page that scrolls on a phone, so Up next comes after the details. */
export const TRIAGE_BODY =
  'flex h-full min-h-0 flex-col max-md:overflow-y-auto max-md:overscroll-contain';
/** The media and the details: what is left over Up next, or on a phone their own height. */
export const TRIAGE_ROW = 'flex min-h-0 flex-1 flex-col min-[900px]:flex-row max-md:flex-none';
/** Where Triage's post plays. */
export const TRIAGE_MEDIA =
  'h-[55vh] shrink-0 bg-black text-white min-[900px]:h-auto min-[900px]:min-w-0 min-[900px]:flex-1 max-md:h-[70dvh]';
