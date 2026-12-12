import { useCallback, useState } from 'react';
import type { LibraryGroup } from '../../../shared/types.ts';

/** What the store needs from `localStorage`. */
type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** One entry per grouping: `libraryCollapsed:<grouping>`, a JSON list of the collapsed groups' keys. */
const PREFIX = 'libraryCollapsed:';
/** More than any library has groups of one grouping in view; a longer list on disk is not ours. */
const MAX_KEYS = 5000;
const MAX_KEY_LENGTH = 200;

const toKeys = (raw: string | null): string[] => {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value))
      return value.filter((k): k is string => typeof k === 'string' && k.length <= MAX_KEY_LENGTH).slice(0, MAX_KEYS);
  } catch {
    // Damaged: nothing collapsed.
  }
  return [];
};

/**
 * Which groups are collapsed (G5), per grouping, for this browser. Every use of `storage` is guarded: blocked or full
 * storage keeps the choice for the visit only, as the layout switch does.
 *
 * The keys name accounts and days, which is library data, so they follow the note drafts' rule (A1, A14b): they are
 * written to disk only while the lock is known to be off (`lockIs(false)`). While it is on, or not known yet, they are
 * kept in memory only, and when it is seen on, the entries already on disk are deleted. `clear()` forgets what is in
 * memory, as the page locks (A14).
 */
export function createCollapsedGroups(storage: () => KeyValueStorage) {
  const memory = new Map<LibraryGroup, ReadonlySet<string>>();
  let lock: boolean | null = null;
  const guarded = (run: (s: KeyValueStorage) => void): void => {
    try {
      run(storage());
    } catch {
      // Storage can be blocked or full.
    }
  };

  const get = (group: LibraryGroup): ReadonlySet<string> => {
    const kept = memory.get(group);
    if (kept) return kept;
    let read: string[] = [];
    if (lock === false) guarded((s) => (read = toKeys(s.getItem(PREFIX + group))));
    const keys = new Set(read);
    // Not kept while the lock is not known yet: once it is known off, the choice on disk is read.
    if (lock !== null) memory.set(group, keys);
    return keys;
  };

  return {
    get,
    /** Collapses group `key` of grouping `group`, or expands it if it was collapsed; returns the new set. */
    toggle(group: LibraryGroup, key: string): ReadonlySet<string> {
      const next = new Set(get(group));
      if (!next.delete(key)) next.add(key);
      memory.set(group, next);
      if (lock === false)
        guarded((s) => (next.size === 0 ? s.removeItem(PREFIX + group) : s.setItem(PREFIX + group, JSON.stringify([...next]))));
      return next;
    },
    /** What the auth status says of the lock: on, off, or not known yet (null). */
    lockIs(enabled: boolean | null): void {
      lock = enabled;
      if (enabled !== true) return;
      guarded((s) => {
        const ours: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k !== null && k.startsWith(PREFIX)) ours.push(k);
        }
        for (const k of ours) s.removeItem(k);
      });
    },
    /** Forgets every collapsed key held in memory (the page is locking). */
    clear(): void {
      memory.clear();
    },
  };
}

export type CollapsedGroups = ReturnType<typeof createCollapsedGroups>;

/** This page's store, on the origin's `localStorage`; main.tsx tells it of the lock. */
export const collapsedGroups = createCollapsedGroups(() => window.localStorage);

/**
 * The collapsed groups of grouping `group`, and how to collapse or expand one. Read once as the list mounts (the grid
 * and list are rebuilt for each query, so a new grouping reads afresh).
 */
export function useCollapsedGroups(group: LibraryGroup, store: CollapsedGroups = collapsedGroups): [ReadonlySet<string>, (key: string) => void] {
  const [keys, setKeys] = useState(() => store.get(group));
  const toggle = useCallback((key: string) => setKeys(store.toggle(group, key)), [group, store]);
  return [keys, toggle];
}
