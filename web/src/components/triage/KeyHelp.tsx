import { useRef, useState } from 'react';
import { Popover } from '../Popover.tsx';

/**
 * The keys of Triage and the post popup (which share them, see triageKeyAction), as the help lists them. Only Escape
 * says something different in each: `escapeText` is what it does in this viewer.
 */
export const keyHelpRows = (escapeText: string): readonly (readonly [string, string])[] => [
  ['← →', 'Previous / next post'],
  ['Shift ← →', 'Previous / next item of a carousel'],
  ['W', 'Mark watched, or not watched'],
  ['D', 'Download'],
  ['L', 'Labels'],
  ['F', 'Folders'],
  ['N', 'Write in the note'],
  ['O', 'Open on Instagram (a new tab)'],
  ['Esc', escapeText],
];

const kbd = 'inline-block rounded border border-line bg-raised px-1.5 font-sans text-xs leading-5 whitespace-nowrap';

type KeyHelpProps = {
  /** What Escape does in this viewer: Triage goes back to the library (the default), the popup closes. */
  escapeText?: string;
  /** More classes for the button (the popup hides it on a touch screen). */
  className?: string;
};

/**
 * The `?` button, and the list of the viewer's keys it opens. While the list is open the keys are its own (like a
 * picker's), and Escape closes it without leaving the viewer. Not on a phone (below `md`), which has no keys and where
 * the header needs the room (MB-2).
 */
export function KeyHelp({ escapeText = 'Back to the library', className = '' }: KeyHelpProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts"
        className={`grid size-8 shrink-0 place-items-center rounded-md border border-line text-sm font-semibold text-muted hover:bg-raised hover:text-fg aria-expanded:border-accent aria-expanded:text-fg tap-target max-md:hidden ${className}`.trimEnd()}
      >
        ?
      </button>
      {open && (
        <Popover anchor={button} onClose={() => setOpen(false)} label="Keyboard shortcuts" align="end" className="p-3">
          <table className="text-sm">
            <tbody>
              {keyHelpRows(escapeText).map(([keys, does]) => (
                <tr key={keys}>
                  <td className="py-1 pe-4 align-top">
                    <kbd className={kbd}>{keys}</kbd>
                  </td>
                  <td className="py-1">{does}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 max-w-64 text-xs text-muted">
            The keys do nothing while you type in the note or while a picker is open. Escape leaves either first.
          </p>
        </Popover>
      )}
    </>
  );
}
