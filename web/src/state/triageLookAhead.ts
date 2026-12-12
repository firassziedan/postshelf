import { hashKey } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { Playback } from '../../../shared/instagram.ts';
import { playbackOptions, playbackStaleTime, wasNotAsked } from '../api/playback.ts';
import { onPageVisibility, pageHidden } from '../lib/pageVisibility.ts';

/** How many posts after the one shown triage gets ready to play ahead of time (spec §8.3). */
export const LOOK_AHEAD = 3;

export type LookAhead = {
  /**
   * Triage shows post `shown` now (null while it shows none), and `ahead` are the posts after it, nearest first. `feed`:
   * fresh links come through the posts' saved-feed page (the list is newest saved first, as the feed is).
   */
  show(shown: number | null, ahead: readonly number[], feed: boolean): void;
  /** Triage is left: the ask under way is given up, and nothing more is asked. */
  close(): void;
};

/**
 * Triage's look-ahead (ruling P51): how the posts after the one shown play is asked for ahead of time, so that stepping
 * on starts the next one at once. The asks go one at a time, nearest post first, each once the one before it has
 * settled, and the first only once the shown post's own playback has. They are unattended (no activity ping): only the
 * shown post's fetch says the user is here. So there is never more than one playback request in flight besides the
 * shown post's (Chrome holds six connections per host, and one waiting at Instagram's pace holds its connection), and
 * the interactive budget goes to posts the user is about to see.
 *
 * - Stepping gives up the ask under way when its post has left the window (the server then drops its Instagram request);
 *   one that is still in it, or that is the post shown now, is kept.
 * - A post is asked ahead at most once while triage is open, whatever the answer, so a failure never loops; one given
 *   up before its answer may be asked again. A post whose answer is fresh in the cache is skipped.
 * - Nothing is asked while the shown post waits on Instagram (PostShelf Bridge away, requests paused, the lane closed, a limit
 *   used up): the posts after it would wait too, and their players ask again when they show.
 * - Nothing is asked while the page is hidden (P52); it goes on once the page shows again.
 */
export function createLookAhead(qc: QueryClient): LookAhead {
  const cache = qc.getQueryCache();
  let shown: number | null = null;
  let ahead: readonly number[] = [];
  let feed = false;
  let running: number | null = null;
  let closed = false;
  const asked = new Set<number>();

  const keyOf = (id: number) => playbackOptions(id).queryKey;
  const find = (id: number) => cache.find<Playback>({ queryKey: keyOf(id), exact: true });
  const fresh = (id: number) => {
    const query = find(id);
    return query !== undefined && !query.isStaleByTime(playbackStaleTime(query.state.data));
  };
  /** The shown post has its answer (or its request failed), and no request for it is under way. */
  const shownPlays = (): boolean => {
    const query = shown === null ? undefined : find(shown);
    return query !== undefined && query.state.status !== 'pending' && query.state.fetchStatus === 'idle' && !wasNotAsked(query.state.data);
  };
  const giveUp = (id: number) => {
    asked.delete(id);
    void qc.cancelQueries({ queryKey: keyOf(id), exact: true });
  };

  const next = () => {
    if (closed || running !== null || pageHidden() || !shownPlays()) return;
    const id = ahead.find((candidate) => !asked.has(candidate) && !fresh(candidate));
    if (id === undefined) return;
    asked.add(id);
    running = id;
    void qc.prefetchQuery(playbackOptions(id, { feed, attended: false })).finally(() => {
      if (running === id) running = null;
      next();
    });
  };

  // The shown post's answer arriving (or changing: its player asked again) is when the look-ahead may begin.
  const unsubscribe = cache.subscribe((event) => {
    if (event.type === 'updated' && shown !== null && event.query.queryHash === hashKey(keyOf(shown))) next();
  });
  const stopWatchingPage = onPageVisibility(next);

  return {
    show(nextShown, nextAhead, nextFeed) {
      if (closed) return;
      shown = nextShown;
      ahead = nextAhead;
      feed = nextFeed;
      if (running !== null && running !== shown && !ahead.includes(running)) {
        giveUp(running);
        running = null;
      }
      next();
    },
    close() {
      closed = true;
      unsubscribe();
      stopWatchingPage();
      if (running !== null) giveUp(running);
      running = null;
    },
  };
}
