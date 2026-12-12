import type { PostNeighbors, Step } from '../state/usePostNeighbors.ts';
import { ChevronLeftIcon, ChevronRightIcon } from './icons.tsx';

type PostNavProps = {
  position: PostNeighbors['position'];
  /**
   * The list, or the first post to step from, has not arrived yet: the controls hold their place, hidden and
   * inert, until it has.
   */
  loading: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  /** A step is under way (or the post is not shown yet): neither button works until it is. */
  busy: boolean;
  onStep: (step: Step) => void;
};

const stepButton =
  'inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2 text-xs font-medium hover:border-muted/40 hover:bg-raised aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:border-line aria-disabled:hover:bg-transparent sm:px-2.5 tap-target';

type StepButtonProps = { step: Step; enabled: boolean; onStep: (step: Step) => void };

/**
 * `aria-disabled` rather than `disabled`: stepping to the end of the list would otherwise disable the button
 * the keyboard is on, and focus would fall to the top of the page.
 */
function StepButton({ step, enabled, onStep }: StepButtonProps) {
  const prev = step === 'prev';
  return (
    <button
      type="button"
      onClick={() => enabled && onStep(step)}
      aria-disabled={!enabled || undefined}
      aria-keyshortcuts={prev ? 'ArrowLeft' : 'ArrowRight'}
      title={prev ? 'Previous post (←)' : 'Next post (→)'}
      className={stepButton}
    >
      {prev && <ChevronLeftIcon className="size-4 rtl:-scale-x-100" />}
      <span className="max-sm:sr-only">{prev ? 'Prev' : 'Next'}</span>
      {!prev && <ChevronRightIcon className="size-4 rtl:-scale-x-100" />}
    </button>
  );
}

/**
 * Previous and next post in the list on screen, with the post's place in it ("123 of 64,210"). Nothing is
 * shown for a post the list does not hold (a link opened from outside it). On a phone only the number shows: with a
 * library of tens of thousands the whole phrase would leave the header's @owner or list name no room (screen readers
 * still hear all of it).
 */
export function PostNav({ position, loading, hasPrev, hasNext, busy, onStep }: PostNavProps) {
  if (!loading && position === null) return null;
  return (
    <div className={`flex shrink-0 items-center gap-1.5 ${loading ? 'invisible' : ''}`} inert={loading}>
      <StepButton step="prev" enabled={hasPrev && !busy} onStep={onStep} />
      <span aria-live="polite" aria-atomic className="px-0.5 text-center text-xs tabular-nums text-muted sm:min-w-14">
        {position && (
          <>
            {position.number.toLocaleString()}
            <span className="max-sm:sr-only"> of {position.total.toLocaleString()}</span>
          </>
        )}
      </span>
      <StepButton step="next" enabled={hasNext && !busy} onStep={onStep} />
    </div>
  );
}
