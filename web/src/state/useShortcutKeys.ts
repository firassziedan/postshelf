import { useEffect, useEffectEvent } from 'react';
import type { RefObject } from 'react';
import { openPickerButton } from '../lib/focusable.ts';
import { keyIgnored } from '../lib/postNavigation.ts';
import type { KeyPhase, PopupKey } from '../lib/postNavigation.ts';

/** Whether the key went to something the user types in. */
const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));

type ShortcutKeys<A extends string> = {
  /** The viewer: a label or folder picker (or another popover) counts as open when its button inside this is expanded. */
  root: RefObject<HTMLElement | null>;
  /** What a key press does, if anything (popupKeyAction, triageKeyAction). */
  decide: (key: PopupKey & { shiftKey: boolean }) => A | null;
  /** The phase each action is taken in (popupKeyPhase, triageKeyPhase). */
  phaseOf: (action: A) => KeyPhase;
  act: (action: A) => void;
};

/**
 * The keys of a viewer (the post popup, triage), heard on the window in two phases (see popupKeyPhase).
 *
 * - The shortcuts are acted on in the capture phase with their default prevented, before the key reaches a focused
 *   video, whose controls take a key as soon as it arrives there (so ← → step posts without also seeking). Space and the
 *   keys the viewer leaves alone keep their meaning in the video.
 * - Escape is decided in the bubble phase, once whatever inside the viewer has a use for it has had its turn: a picker
 *   that is open closes itself and calls preventDefault, and a new label or folder name form closes only itself and
 *   stops the key there. The decision also waits until every handler of the key has run (a picker's may come after this
 *   one), and is taken again then.
 * - A held key's repeats, keys typed into an input method (composing), and keys with Ctrl, ⌘ or Alt (the browser's own
 *   shortcuts) are left alone, and so is every key while the viewer is inert (the password lock's veil is over it).
 */
export function useShortcutKeys<A extends string>({ root, decide, phaseOf, act }: ShortcutKeys<A>): void {
  const onAction = useEffectEvent(act);
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const listener = (phase: KeyPhase) => (e: KeyboardEvent) => {
      // Not the viewer's: a repeat, a key being composed, the browser's own shortcuts, and every key while it is inert.
      if (keyIgnored(e, root.current)) return;
      const read = () =>
        decide({
          key: e.key,
          code: e.code,
          defaultPrevented: e.defaultPrevented,
          targetIsEditable: isEditable(e.target),
          popoverOpen: openPickerButton(root.current) !== null,
          shiftKey: e.shiftKey,
        });
      const action = read();
      if (action === null || phaseOf(action) !== phase) return;
      if (phase === 'capture') {
        e.preventDefault();
        onAction(action);
        return;
      }
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (read() === action) onAction(action);
      });
    };
    const onCapture = listener('capture');
    const onBubble = listener('bubble');
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onBubble);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onBubble);
      clearTimeout(pending);
    };
  }, [root, decide, phaseOf]);
}
