import { useCallback, useState } from 'react';

export type Layout = 'grid' | 'list';

const KEY = 'libraryLayout';

function readLayout(): Layout {
  try {
    return localStorage.getItem(KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

/** Grid or list, remembered across reloads in localStorage (the choice only lasts the visit if storage is blocked). */
export function useLayout(): [Layout, (layout: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(readLayout);
  const update = useCallback((next: Layout) => {
    setLayout(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Storage can be blocked.
    }
  }, []);
  return [layout, update];
}
