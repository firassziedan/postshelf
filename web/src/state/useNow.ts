import { useEffect, useState } from 'react';

/**
 * The browser's time, renewed every `everyMs` (and not at all while `enabled` is false): for countdowns, since the
 * server sends no event when only time has passed.
 */
export function useNow(everyMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, enabled]);
  return now;
}
