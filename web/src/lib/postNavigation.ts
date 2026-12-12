import { isShutOut } from './shutOut.ts';

/** Where a post sits in a list, and the ids on either side of it. */
export type Neighbors = {
  prev: number | null;
  next: number | null;
  /** The post's 0-based position in the list; null when it is not in it (a link to a post the view does not hold). */
  index: number | null;
};

/** The posts before and after `currentId` in `ids`, the snapshot of the list on screen (see postIdsOptions). */
export function neighborIds(ids: readonly number[], currentId: number): Neighbors {
  const index = ids.indexOf(currentId);
  if (index < 0) return { prev: null, next: null, index: null };
  return { prev: ids[index - 1] ?? null, next: ids[index + 1] ?? null, index };
}

export type PopupKey = {
  key: string;
  /** The physical key (`KeyboardEvent.code`): on an Arabic layout the W key types "ص", but is still `KeyW`. */
  code?: string;
  /** Something has already used this key (a picker that is open takes Escape). */
  defaultPrevented: boolean;
  /** The key went to a field the user types in; the arrows move its caret and `w` is a letter. */
  targetIsEditable: boolean;
  /** A picker (labels, folders) is open over the popup. */
  popoverOpen: boolean;
  /** Shift was held: with an arrow, it moves between the slides of a carousel instead of between posts. */
  shiftKey?: boolean;
};

export type PopupAction = 'prev' | 'next' | 'prevItem' | 'nextItem' | 'toggleWatched' | 'download' | 'close';

/** One printable ASCII character, the space included. */
const PRINTABLE_ASCII = /^[ -~]$/;

/**
 * Whether a key press is the letter `letter` (a–z, in lower case) as a shortcut: typed as that letter, in either case,
 * or pressed at that letter's place on the keyboard on a layout that types another script there (Arabic, Cyrillic).
 * Not where that place types a printable ASCII character, which is a character that layout means (AZERTY types "z" at
 * W, Dvorak a comma) and not the letter (P22).
 */
export const isLetterKey = ({ key, code }: Pick<PopupKey, 'key' | 'code'>, letter: string): boolean =>
  key.toLowerCase() === letter || (code === `Key${letter.toUpperCase()}` && !PRINTABLE_ASCII.test(key));

/**
 * The keys every viewer has (the post popup and triage build on these: see triageKeyAction), and what each does, if
 * anything: ← and → step through the list (P14), Shift+← and Shift+→ through the slides of a carousel, `w` toggles
 * watched, `d` downloads, Escape closes. The letters and arrows are shortcuts, so they stay out of the way of typing and
 * of an open picker; Escape closes from anywhere (the note is saved as the popup goes away) unless something inside the
 * popup used it first. The letters are found by their place on the keyboard too, so they work on a layout with another
 * script (Arabic, Cyrillic): but not where that place types a printable ASCII character, which is a character that
 * layout means (AZERTY types "z" at W, Dvorak a comma) and not the letter.
 */
export function popupKeyAction(e: PopupKey): PopupAction | null {
  const { key, code, defaultPrevented, targetIsEditable, popoverOpen, shiftKey = false } = e;
  if (defaultPrevented) return null;
  if (key === 'Escape') return 'close';
  if (targetIsEditable || popoverOpen) return null;
  if (key === 'ArrowLeft') return shiftKey ? 'prevItem' : 'prev';
  if (key === 'ArrowRight') return shiftKey ? 'nextItem' : 'next';
  if (isLetterKey({ key, code }, 'w')) return 'toggleWatched';
  if (isLetterKey({ key, code }, 'd')) return 'download';
  return null;
}

/** Which pass of a key press through the page the popup acts on a key in (see popupKeyPhase). */
export type KeyPhase = 'capture' | 'bubble';

/**
 * Whether a viewer (the post popup, triage) leaves a key press alone, whatever the key: a held key's repeats, keys
 * typed into an input method (composing), keys with Ctrl, ⌘ or Alt (the browser's own shortcuts), and every key while
 * the viewer's `root` is inert (the password lock's veil is over it, see AuthGate).
 */
export const keyIgnored = (
  e: Pick<KeyboardEvent, 'repeat' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'>,
  root: Parameters<typeof isShutOut>[0],
): boolean => e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isShutOut(root);

/**
 * When the popup acts on a key it uses. The arrows and letters in the capture phase, before the key reaches a focused
 * `<video>`, whose controls would seek on it as soon as it arrives. Escape in the bubble phase, as it always was, so
 * whatever inside the popup has a use for it goes first: a picker closes itself, a new label or folder name form
 * closes only itself (and keeps the key from the popup), the note field is left.
 */
export const popupKeyPhase = (action: PopupAction): KeyPhase => (action === 'close' ? 'bubble' : 'capture');
