import type {
  BridgeState,
  IgRequestEntry,
  IgRequestKind,
  Lane,
  PacerStatus,
  PauseState,
  Playback,
  ProbeReport,
  SyncStatus,
} from '../../../shared/instagram.ts';
import { secureContext } from './secureContext.ts';

// The words for Instagram's state: the banner, Settings, and the player. Kept apart from the components so they can be
// tested. Every state has a sentence: nothing about Instagram fails silently.

const count = (value: number) => value.toLocaleString();
const MINUTE_MS = 60_000;

/** The banner's sentence for a pause. */
export function pauseMessage(p: PauseState): string {
  return p.kind === 'user' ? 'Instagram paused by you.' : `Instagram paused — ${p.reason}`;
}

/**
 * The time left until `resetAtMs`, as hours and minutes (`1:23`), rounded up to the minute so it only reads `0:00`
 * once the time has come. Both times are epoch ms; the browser's clock gives `nowMs`.
 */
export function countdown(resetAtMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.ceil((resetAtMs - nowMs) / MINUTE_MS));
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** What waiting for a used-up budget reads like. */
export const budgetMessage = (resetAtMs: number, nowMs: number): string =>
  `Waiting on Instagram (budget resets in ${countdown(resetAtMs, nowMs)})`;

/** What the hold after a 429 reads like. */
export const slowDownMessage = (untilMs: number, nowMs: number): string =>
  `Instagram asked to slow down. Requests start again in ${countdown(untilMs, nowMs)}.`;

/**
 * The extension's line in Settings. `secure`: whether the page is a secure context. One on plain http (a phone over
 * Wi-Fi) has no code to paste, which only this computer gets (L5, L6), so its not-paired line says only that (L11).
 */
export function bridgeLine(state: BridgeState, secure = secureContext()): string {
  if (state.connected) return state.extensionVersion ? `Connected (PostShelf Bridge ${state.extensionVersion})` : 'Connected';
  if (state.paired) return 'Not connected. PostShelf Bridge connects by itself while Chrome is open.';
  return secure ? 'Not paired yet. Paste the code and the port into PostShelf Bridge, then press Pair.' : 'Not paired yet.';
}

/** The Instagram tab's line in Settings. */
export function tabLine(state: BridgeState): string {
  if (!state.connected) return 'Unknown while PostShelf Bridge is not connected.';
  return state.tabReady ? 'Ready' : 'None open yet. PostShelf Bridge opens one, pinned, when it needs one.';
}

/** The linked account's line in Settings: the account id this library belongs to, and a warning if Chrome differs. */
export function accountLine(state: BridgeState): string {
  const bound = state.boundAccount;
  if (bound === null) return 'None yet. The first answer from Instagram links this library to the account Chrome is logged into.';
  if (state.igUserId !== null && state.igUserId !== bound) return `${bound} — Chrome is logged into another account (${state.igUserId}).`;
  return bound;
}

/** Today's use of both lanes' budgets, in one line. */
export function budgetLine({ interactive, background }: PacerStatus): string {
  return [
    `Today: ${count(interactive.usedToday)} of ${count(interactive.perDay)} while you watch`,
    `${count(background.usedToday)} of ${count(background.perDay)} in the background`,
    `${count(background.usedHour)} of ${count(background.perHour)} this hour`,
  ].join(' · ');
}

/** The pace, which Settings shows but does not let anyone change yet (P8). */
export const PACE_SENTENCE =
  'The dashboard asks Instagram one thing at a time: 3 to 5 seconds apart while you watch, 6 to 12 seconds apart in the background, and only for a couple of minutes after you last used the viewer. When Instagram asks it to slow down, it waits a minute, then twice as long each time, and three times in a row pause everything until you resume. These limits lower the risk to your account, but cannot remove it, and cannot be changed yet.';

const LANES: Readonly<Record<Lane, string>> = { interactive: 'While you watch', background: 'Background' };
const KINDS: Readonly<Record<IgRequestKind, string>> = { saved_feed: 'Saved posts page', media_info: 'Post info', probe: 'Test' };
const OUTCOMES: Readonly<Record<IgRequestEntry['outcome'], string>> = {
  ok: 'OK',
  unavailable: 'Not available',
  rate_limited: 'Asked to slow down',
  hard_stop: 'Stopped everything',
  transient: 'No proper answer',
  timeout: 'No answer',
};

export const laneLabel = (lane: Lane): string => LANES[lane];
export const kindLabel = (kind: IgRequestKind): string => KINDS[kind];
export const outcomeLabel = (outcome: IgRequestEntry['outcome']): string => OUTCOMES[outcome];

/** The result of Test connection in a sentence. */
export function probeLine(report: ProbeReport): string {
  if (report.stopped !== null) return `The test stopped — ${report.stopped}`;
  const first = report.pages[0];
  if (first === undefined) return 'The test sent no request to Instagram.';
  return `Instagram answered: ${count(first.itemCount)} ${first.itemCount === 1 ? 'post' : 'posts'} on the first page.`;
}

/** How long a first sync takes, and when it runs: Settings says it next to Start. */
export const SYNC_PACE_SENTENCE =
  'A first pass takes about 3–5 hours at the safe pace and only runs while the app and Chrome are open.';

const longDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const progress = (s: SyncStatus) => `page ${count(s.pagesDone)} · ${count(s.itemsSeen)} posts checked · ${count(s.added)} new`;

/** A sync run is under way or due to go on (the server's rule): the first pass has not ended, or a later run began. */
export const syncPending = (s: SyncStatus): boolean => s.fullPassCompletedAt === null || s.lastRunFinishedAt === null;

/**
 * The sync's state in one sentence. `pacer` gives the budget's reset time while the sync waits on it; `nowMs` is the
 * browser's clock, and `formatDate` writes a day (the viewer's own format by default).
 */
export function syncLine(
  s: SyncStatus,
  pacer: PacerStatus | null,
  nowMs: number,
  formatDate: (ms: number) => string = longDate,
): string {
  if (s.state === 'running') return s.pagesDone === 0 ? 'Syncing — asking Instagram for the first page…' : `Syncing — ${progress(s)}`;
  if (s.state === 'waiting') {
    if (s.waitingFor === 'bridge') return 'Waiting for Chrome and PostShelf Bridge';
    if (s.waitingFor === 'paused') return 'Paused with Instagram';
    const resetAt = pacer?.background.resetAt ?? null;
    return resetAt === null ? 'Waiting on Instagram (the background budget is used up)' : budgetMessage(resetAt, nowMs);
  }
  const pending = syncPending(s);
  // On, with a run to go on, and still idle: it stopped by itself.
  if (s.enabled && pending) return s.error === null ? 'Stopped. Press Sync now to go on.' : `Stopped — ${s.error}`;
  if (s.fullPassCompletedAt !== null && (!pending || s.pagesDone === 0)) {
    const done = `First pass done on ${formatDate(s.fullPassCompletedAt)}`;
    const checked = s.lastRunFinishedAt !== null && s.lastRunFinishedAt > s.fullPassCompletedAt;
    return checked ? `${done} · last checked ${formatDate(s.lastRunFinishedAt as number)}` : done;
  }
  if (s.pagesDone > 0) return `Stopped at ${progress(s)}. Start goes on from there.`;
  return 'Not started yet.';
}

/** Why the last run ended early, under the sentence; null when there is no reason or the sentence already gives it. */
export function syncNote(s: SyncStatus): string | null {
  if (s.state !== 'idle' || (s.enabled && syncPending(s))) return null;
  return s.error;
}

/** A time of day in the viewer's own format (epoch ms). */
export const timeOfDay = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * The line under Instagram's embed, saying why the app's own player is not playing the post: the only explanation the
 * user gets, so every reason has a sentence, with or without its time or message. `nowMs` is the browser's clock, and
 * `formatTime` writes a time of day (the viewer's own format by default).
 */
export function playbackLine(
  p: Extract<Playback, { source: 'embed' }>,
  nowMs: number,
  formatTime: (ms: number) => string = timeOfDay,
): string {
  switch (p.reason) {
    case 'not_connected':
      return "PostShelf Bridge isn't connected — this is Instagram's embed, which plays public posts only.";
    case 'budget':
      return p.retryAt === null ? "Waiting on Instagram (today's budget is used up)" : budgetMessage(p.retryAt, nowMs);
    case 'rate_limited':
      return p.retryAt === null
        ? 'Instagram asked to slow down — trying again in a few minutes.'
        : `Instagram asked to slow down — trying again at ${formatTime(p.retryAt)}.`;
    case 'idle':
      return 'Waiting on Instagram…';
    case 'paused':
      return p.message === '' ? 'Instagram paused.' : `Instagram paused — ${p.message}`;
    case 'error':
      return p.message === '' ? "Couldn't reach Instagram." : `Couldn't reach Instagram: ${p.message}`;
  }
}
