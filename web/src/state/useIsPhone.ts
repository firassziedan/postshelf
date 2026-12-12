import { useSyncExternalStore } from 'react';

/** Tailwind's `max-md`: the page is narrower than 48rem. The same query the CSS uses, so the two never disagree. */
const PHONE = '(width < 48rem)';

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(PHONE);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};
const isPhone = () => window.matchMedia(PHONE).matches;

/** Whether the page is at phone width (below `md`), following it as the window is resized or the phone turned. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, () => false);
}
