import { useInstagramStatus, useResumeInstagram } from '../api/instagram.ts';
import { pauseMessage } from '../lib/instagramCopy.ts';

const resumeButton =
  'shrink-0 rounded-md border border-line bg-surface ps-3 pe-3 py-1 text-sm font-medium text-fg hover:bg-raised disabled:opacity-60';

/**
 * The bar above every page while Instagram requests are paused. Instagram stopping them (a check of the account, the
 * wrong account, three 429s in a row) is a red bar that says why and is announced; the user's own pause is a quiet
 * one-line bar. Both have Resume, which is the only way requests start again. Nothing shows while they run.
 */
export function InstagramBanner() {
  const pause = useInstagramStatus().data?.pacer.pause ?? null;
  const resume = useResumeInstagram();
  if (pause === null) return null;

  const button = (
    <button type="button" onClick={() => resume.mutate()} disabled={resume.isPending} className={resumeButton}>
      {resume.isPending ? 'Resuming…' : 'Resume'}
    </button>
  );
  if (pause.kind === 'user')
    return (
      <div role="status" className="flex shrink-0 items-center gap-3 border-b border-line bg-raised ps-4 pe-3 py-1.5 text-sm text-muted">
        <p className="min-w-0 flex-1 truncate">{pauseMessage(pause)}</p>
        {button}
      </div>
    );
  return (
    <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-danger/60 bg-danger/15 ps-4 pe-3 py-2 text-sm text-fg">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />
      <p dir="auto" className="min-w-0 flex-1 wrap-anywhere">
        {pauseMessage(pause)}
      </p>
      {button}
    </div>
  );
}
