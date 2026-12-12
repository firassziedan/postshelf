import { useId } from 'react';
import { solidButton, outlineButton } from '../importUi.tsx';
import { timeAgo } from '../../lib/dates.ts';

type ResumePromptProps = {
  /** The post triage stopped at: its place in the list (from 0), and when it stopped there (unix seconds). */
  index: number;
  total: number;
  updatedAt: number;
  onResume: () => void;
  onStartOver: () => void;
};

/**
 * Asked when triage opens on a list it was left in before, past its first post: go on from the post it stopped at, or
 * start from the top. Nothing plays and nothing is saved until the user answers. Resume has the keyboard, so Enter goes
 * on (and Escape still leaves triage).
 */
export function ResumePrompt({ index, total, updatedAt, onResume, onStartOver }: ResumePromptProps) {
  const titleId = useId();
  return (
    <div className="grid h-full place-items-center p-6">
      <section
        aria-labelledby={titleId}
        className="flex w-full max-w-md flex-col items-center gap-5 rounded-xl border border-line bg-surface p-6 text-center shadow-xl shadow-black/20"
      >
        <h2 id={titleId} className="text-base font-medium text-balance">
          Resume where you stopped — post {(index + 1).toLocaleString()} of {total.toLocaleString()},{' '}
          {timeAgo(updatedAt * 1000, Date.now())}
        </h2>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" autoFocus onClick={onResume} className={solidButton}>
            Resume
          </button>
          <button type="button" onClick={onStartOver} className={outlineButton}>
            Start from top
          </button>
        </div>
      </section>
    </div>
  );
}
