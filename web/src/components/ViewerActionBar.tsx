import type { Step } from '../state/usePostNeighbors.ts';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from './icons.tsx';

/** The bar: pinned under the page that scrolls, and the one that keeps clear of the home bar (M5). */
export const ACTION_BAR =
  'flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden';
const button =
  'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-line px-3 text-sm font-medium text-muted hover:bg-raised aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent';
const watchedButton = `${button} min-w-0 flex-1 hover:border-success/60 hover:text-success aria-pressed:border-success aria-pressed:bg-success aria-pressed:text-canvas aria-pressed:hover:bg-success aria-pressed:hover:text-canvas`;

type ActionBarNav = {
  hasPrev: boolean;
  hasNext: boolean;
  /** A step is under way (or the post is not shown yet): neither button works until it is. */
  busy: boolean;
  onStep: (step: Step) => void;
};

type ViewerActionBarProps = {
  /** Prev and Next; null leaves them out, for a post the list does not hold (as PostNav does). */
  nav: ActionBarNav | null;
  /** Whether the post shown is watched; null while it is still loading, when the button holds its place and waits. */
  watched: boolean | null;
  onToggleWatched: () => void;
};

/**
 * The post popup's and Triage's thumb bar on a phone (M5): Prev, Watched and Next at the bottom of the screen, where a
 * thumb reaches, rather than only in the header's top corner. 44 px tall, so each button is a whole tap target. From
 * `md` up it is not shown: the header and the keys do this there.
 *
 * `aria-disabled` rather than `disabled`, as in PostNav: a button that reaches the end of the list keeps the focus.
 */
export function ViewerActionBar({ nav, watched, onToggleWatched }: ViewerActionBarProps) {
  const stepButton = (step: Step, enabled: boolean) => (
    <button
      type="button"
      onClick={() => enabled && nav?.onStep(step)}
      aria-disabled={!enabled || undefined}
      aria-label={step === 'prev' ? 'Previous post' : 'Next post'}
      className={button}
    >
      {step === 'prev' && <ChevronLeftIcon className="size-5 rtl:-scale-x-100" />}
      {step === 'prev' ? 'Prev' : 'Next'}
      {step === 'next' && <ChevronRightIcon className="size-5 rtl:-scale-x-100" />}
    </button>
  );
  return (
    // `data-thumb-bar` lifts the toasts above the bar while it is on screen (ToastViewport).
    <div role="group" aria-label="Post actions" data-thumb-bar="" className={ACTION_BAR}>
      {nav && stepButton('prev', nav.hasPrev && !nav.busy)}
      <button
        type="button"
        onClick={() => watched !== null && onToggleWatched()}
        aria-pressed={watched === true}
        aria-disabled={watched === null || undefined}
        className={watchedButton}
      >
        <CheckIcon className="size-4 shrink-0" strokeWidth={2.5} />
        Watched
      </button>
      {nav && stepButton('next', nav.hasNext && !nav.busy)}
    </div>
  );
}
