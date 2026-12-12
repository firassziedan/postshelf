import { useCallback, useEffect, useMemo, useRef } from 'react';
import { api } from '../api/client.ts';

/** At most one activity ping per this long: the interactive lane stays open 120 s after the last one (P7). */
export const ACTIVITY_EVERY_MS = 30_000;

/**
 * A throttle for the activity pings: `ping()` sends unless one went out less than `everyMs` ago, and `ping(true)`
 * sends in any case. `now` is the browser's clock.
 */
export function createActivityPinger(send: () => void, now: () => number = Date.now, everyMs = ACTIVITY_EVERY_MS) {
  let last = -Infinity;
  return {
    ping(force = false) {
      const at = now();
      if (!force && at - last < everyMs) return;
      last = at;
      send();
    },
  };
}

/** Tells the server the user is here; a failure only means the lane may close sooner, so it is not reported. */
const sendActivity = () => void api.post('/api/instagram/activity').catch(() => {});

/**
 * Keeps Instagram's interactive lane open while the user is in the viewer: `POST /api/instagram/activity` once when
 * `enabled` turns on, then at most every 30 s while there is key or pointer input on the window, or while
 * `notePlaying()` is called (a video playing with nobody touching anything still counts as being there).
 */
export function useInstagramActivity(enabled: boolean): { notePlaying(): void } {
  const pinger = useRef<ReturnType<typeof createActivityPinger> | null>(null);
  pinger.current ??= createActivityPinger(sendActivity);
  const on = useRef(enabled);

  useEffect(() => {
    on.current = enabled;
    if (!enabled) return;
    const { ping } = pinger.current!;
    ping(true);
    const onInput = () => ping();
    const options = { passive: true, capture: true };
    window.addEventListener('keydown', onInput, options);
    window.addEventListener('pointerdown', onInput, options);
    window.addEventListener('pointermove', onInput, options);
    return () => {
      window.removeEventListener('keydown', onInput, options);
      window.removeEventListener('pointerdown', onInput, options);
      window.removeEventListener('pointermove', onInput, options);
    };
  }, [enabled]);

  const notePlaying = useCallback(() => {
    if (on.current) pinger.current?.ping();
  }, []);
  return useMemo(() => ({ notePlaying }), [notePlaying]);
}
