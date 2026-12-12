import { isLetterKey, popupKeyAction } from './postNavigation.ts';
import type { KeyPhase, PopupKey } from './postNavigation.ts';

export type TriageAction =
  | 'prev'
  | 'next'
  | 'prevItem'
  | 'nextItem'
  | 'toggleWatched'
  | 'download'
  | 'labels'
  | 'folders'
  | 'note'
  | 'open'
  | 'exit';

/** Triage's letters besides the viewers' W and D. */
const LETTERS: readonly (readonly [string, TriageAction])[] = [
  ['l', 'labels'],
  ['f', 'folders'],
  ['n', 'note'],
  ['o', 'open'],
];

/**
 * What a key press does in triage, and in the post popup, which shows the same details and has the same keys (UX-8),
 * if anything. First the viewers' common keys (see popupKeyAction): ← → step posts, Shift+← → a carousel's slides, `W`
 * toggles watched, `D` downloads, and Escape leaves (back to the library from triage; the popup closes). Then `L` and
 * `F` open the label and folder pickers, `N` goes to the note and `O` opens the post on Instagram.
 * They have the popup's guards: while the user types, or a picker (or the key help) is open, only Escape does
 * anything, and not when something else has used it already. The letters work by their place on the keyboard too, on
 * a layout with another script (P22).
 */
export function triageKeyAction(e: PopupKey & { shiftKey: boolean }): TriageAction | null {
  const popup = popupKeyAction(e);
  if (popup !== null) return popup === 'close' ? 'exit' : popup;
  if (e.defaultPrevented || e.targetIsEditable || e.popoverOpen) return null;
  return LETTERS.find(([letter]) => isLetterKey(e, letter))?.[1] ?? null;
}

/**
 * When triage acts on a key (as popupKeyPhase): the shortcuts in the capture phase, before a focused `<video>` seeks on
 * an arrow; Escape in the bubble phase, after a picker, a new label or folder name form or the key help has had it.
 */
export const triageKeyPhase = (action: TriageAction): KeyPhase => (action === 'exit' ? 'bubble' : 'capture');
