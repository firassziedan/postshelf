import { captionDirection } from '../../../shared/textDirection.ts';
import { captionText } from '../lib/caption.ts';

/**
 * Caption text laid out in the direction it reads in (see captionDirection), with its line breaks kept and
 * the blank lines at its edges left out.
 */
export function Caption({ text, className = '' }: { text: string; className?: string }) {
  const shown = captionText(text);
  return (
    <p dir={captionDirection(shown)} className={`whitespace-pre-wrap wrap-anywhere text-start ${className}`}>
      {shown}
    </p>
  );
}
