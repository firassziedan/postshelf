import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LibraryQuery } from '../../../shared/types.ts';
import { postIdsOptions, postOptions } from '../api/hooks.ts';
import { createLookAhead, LOOK_AHEAD } from './triageLookAhead.ts';
import type { LookAhead } from './triageLookAhead.ts';
import { createTriageWalk } from './triageWalk.ts';
import type { TriageWalkController, TriageWalkState } from './triageWalk.ts';

/** How long the details of a post ahead, fetched while another is shown, count as fresh to a further prefetch. */
const AHEAD_FRESH_MS = 30_000;

const NO_IDS: readonly number[] = [];

export type TriageWalk = TriageWalkState &
  Pick<TriageWalkController, 'retry' | 'resume' | 'startFromTop' | 'step' | 'jump'> & {
    /** The list's ids once it has loaded; none before. */
    ids: readonly number[];
  };

/**
 * Triage's walk through the list `query` describes (see createTriageWalk): opened when the component mounts, which
 * takes the list afresh (P55), and closed when it goes, which saves the post shown. Render one walk per filter (`key`
 * it by the query): a new filter starts afresh.
 */
export function useTriageWalk(query: LibraryQuery): TriageWalk {
  const qc = useQueryClient();
  const [walk] = useState(() => createTriageWalk(qc, query));
  // Keeps the list's snapshot in the cache while triage shows it (the upcoming strip's windows are slices of it). The
  // walk takes it afresh itself, so this never fetches.
  useQuery({ ...postIdsOptions(query), enabled: false });
  useEffect(() => {
    walk.open();
    return () => walk.close();
  }, [walk]);
  const state = useSyncExternalStore(walk.subscribe, walk.getState, walk.getState);
  return {
    ...state,
    ids: state.list.status === 'ready' ? state.list.ids : NO_IDS,
    retry: walk.retry,
    resume: walk.resume,
    startFromTop: walk.startFromTop,
    step: walk.step,
    jump: walk.jump,
  };
}

/**
 * Gets the posts after the one shown ready (spec §8.3): their details at once (local reads), and how they play one at a
 * time, unattended, once the shown post plays (see createLookAhead, rulings P51 and P52). `feed`: their links come
 * through the saved-feed page, for a list newest saved first.
 */
export function useTriageLookAhead(ids: readonly number[], shown: TriageWalkState['shown'], feed: boolean): void {
  const qc = useQueryClient();
  const runner = useRef<LookAhead | null>(null);
  useEffect(() => {
    const created = createLookAhead(qc);
    runner.current = created;
    return () => {
      created.close();
      runner.current = null;
    };
  }, [qc]);

  const ahead = shown === null ? [] : ids.slice(shown.index + 1, shown.index + 1 + LOOK_AHEAD);
  const aheadKey = ahead.join(',');
  const shownId = shown?.id ?? null;
  useEffect(() => {
    const next = aheadKey === '' ? [] : aheadKey.split(',').map(Number);
    runner.current?.show(shownId, next, feed);
    for (const id of next) void qc.prefetchQuery({ ...postOptions(id), staleTime: AHEAD_FRESH_MS });
  }, [qc, shownId, aheadKey, feed]);
}
