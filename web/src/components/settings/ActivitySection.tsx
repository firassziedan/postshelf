import type { BridgeState, IgRequestEntry, PacerStatus } from '../../../../shared/instagram.ts';
import { useInstagramRequests, usePauseInstagram, useProbe, useResumeInstagram } from '../../api/instagram.ts';
import {
  PACE_SENTENCE,
  budgetLine,
  countdown,
  kindLabel,
  laneLabel,
  outcomeLabel,
  pauseMessage,
  probeLine,
  slowDownMessage,
} from '../../lib/instagramCopy.ts';
import { errorMessage } from '../../queryClient.ts';
import { useNow } from '../../state/useNow.ts';
import { Spinner, card, outlineButton } from '../importUi.tsx';

/** How often the countdowns are worked out again from the browser's clock (they show minutes). */
const CLOCK_TICK_MS = 5000;

/** The Pause switch: on while Instagram requests may go out. */
function PauseSwitch({ pacer }: { pacer: PacerStatus }) {
  const pause = usePauseInstagram();
  const resume = useResumeInstagram();
  const on = pacer.pause === null;
  const busy = pause.isPending || resume.isPending;
  return (
    <div className="flex items-center gap-3">
      <span id="ig-requests-label" className="text-sm font-medium">
        Instagram requests
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="ig-requests-label"
        onClick={() => (on ? pause.mutate() : resume.mutate())}
        disabled={busy}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-60 ${
          on ? 'border-accent bg-accent' : 'border-line bg-raised'
        }`}
      >
        <span
          aria-hidden
          className={`inline-block size-4 rounded-full shadow transition-transform ${
            on ? 'bg-on-accent ltr:translate-x-6 rtl:-translate-x-6' : 'bg-muted ltr:translate-x-1 rtl:-translate-x-1'
          }`}
        />
      </button>
      <span className="text-sm text-muted">{on ? 'On' : 'Paused'}</span>
    </div>
  );
}

/** What is holding requests back right now, if anything, in words; the countdowns run on the browser's clock. */
function Waits({ pacer, bridge, now }: { pacer: PacerStatus; bridge: BridgeState; now: number }) {
  const lines: string[] = [];
  if (pacer.pause !== null) lines.push(pauseMessage(pacer.pause));
  else if (!bridge.connected) lines.push('PostShelf Bridge is not connected, so nothing is sent to Instagram.');
  if (pacer.backoffUntil !== null && pacer.backoffUntil > now) lines.push(slowDownMessage(pacer.backoffUntil, now));
  const { interactive, background } = pacer;
  if (interactive.resetAt !== null && interactive.resetAt > now)
    lines.push(`The budget while you watch is used up. It resets in ${countdown(interactive.resetAt, now)}.`);
  if (background.resetAt !== null && background.resetAt > now)
    lines.push(`The background budget is used up. It resets in ${countdown(background.resetAt, now)}.`);
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {lines.map((line) => (
        <li key={line} dir="auto" className="wrap-anywhere">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Test connection: one saved-feed page through the bridge, and what Instagram answered. */
function TestConnection({ pacer, bridge }: { pacer: PacerStatus; bridge: BridgeState }) {
  const probe = useProbe();
  const blocked = !bridge.connected ? 'Connect PostShelf Bridge first.' : pacer.pause !== null ? 'Resume Instagram requests first.' : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => probe.mutate()} disabled={probe.isPending || blocked !== null} className={outlineButton}>
          {probe.isPending && <Spinner />}
          {probe.isPending ? 'Testing…' : 'Test connection'}
        </button>
        <span className="text-sm text-muted">{blocked ?? 'Asks Instagram for one page of your saved posts, as background work.'}</span>
      </div>
      {probe.isSuccess && (
        <div className="flex flex-col gap-1">
          <p role="status" dir="auto" className="text-sm wrap-anywhere">
            {probeLine(probe.data)}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer text-muted hover:text-fg">Details</summary>
            <pre dir="ltr" className="mt-2 max-h-80 overflow-auto rounded-md border border-line bg-canvas p-3 text-xs">
              {JSON.stringify(probe.data, null, 2)}
            </pre>
          </details>
        </div>
      )}
      {probe.isError && (
        <p role="alert" className="text-sm text-danger wrap-anywhere">
          {errorMessage(probe.error)}
        </p>
      )}
    </div>
  );
}

const head = 'py-2 font-medium';
const cell = 'py-2 align-baseline whitespace-nowrap';
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });

/** The latest requests sent to Instagram, newest first: when, through which lane, what for, and how it went. */
function RequestsTable() {
  const requests = useInstagramRequests();
  if (requests.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (requests.isError)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <span className="wrap-anywhere">Could not load the requests: {errorMessage(requests.error)}</span>
        <button type="button" onClick={() => void requests.refetch()} className={outlineButton}>
          Try again
        </button>
      </div>
    );
  if (requests.data.length === 0)
    return <p className="text-sm text-muted">No requests to Instagram yet. Each one the dashboard sends is listed here.</p>;
  return (
    <div className={`${card} overflow-x-auto`}>
      <table className="w-full min-w-[34rem] text-sm">
        <caption className="sr-only">Recent requests to Instagram, newest first</caption>
        <thead className="border-b border-line text-xs text-muted">
          <tr>
            <th scope="col" className={`${head} ps-4 pe-3 text-start`}>Time</th>
            <th scope="col" className={`${head} pe-3 text-start`}>Lane</th>
            <th scope="col" className={`${head} pe-3 text-start`}>Kind</th>
            <th scope="col" className={`${head} pe-3 text-end`}>Status</th>
            <th scope="col" className={`${head} pe-4 text-start`}>Outcome</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {requests.data.map((row: IgRequestEntry, i) => (
            <tr key={`${row.at}-${i}`}>
              <td className={`${cell} ps-4 pe-3`}>{when(row.at)}</td>
              <td className={`${cell} pe-3`}>{laneLabel(row.lane)}</td>
              <td className={`${cell} pe-3`}>{kindLabel(row.kind)}</td>
              <td className={`${cell} pe-3 text-end tabular-nums`}>{row.status === 0 ? '–' : row.status}</td>
              <td className={`${cell} pe-4 ${row.outcome === 'ok' ? '' : 'text-warning'}`}>{outcomeLabel(row.outcome)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Instagram activity: the Pause switch and why requests are held, the day's budgets, the fixed pace (P8), Test
 * connection, and the latest requests.
 */
export function ActivitySection({ pacer, bridge }: { pacer: PacerStatus; bridge: BridgeState }) {
  const now = useNow(CLOCK_TICK_MS);
  return (
    <section aria-labelledby="activity-title" className="flex flex-col gap-3">
      <h2 id="activity-title" className="text-lg font-semibold tracking-tight">
        Instagram activity
      </h2>
      <div className={`${card} flex flex-col gap-3 ps-4 pe-4 py-4`}>
        <PauseSwitch pacer={pacer} />
        <Waits pacer={pacer} bridge={bridge} now={now} />
        <p className="text-sm tabular-nums">{budgetLine(pacer)}</p>
        <p className="text-xs text-muted">{PACE_SENTENCE}</p>
        <div className="border-t border-line pt-3">
          <TestConnection pacer={pacer} bridge={bridge} />
        </div>
      </div>
      <h3 className="text-sm font-semibold">Recent requests</h3>
      <RequestsTable />
    </section>
  );
}
