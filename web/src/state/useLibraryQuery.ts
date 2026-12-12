import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { parseLibraryQuery, serializeLibraryQuery } from '../../../shared/query.ts';
import type { LibraryQuery } from '../../../shared/types.ts';

/**
 * The library's filters and sort, kept in the URL so a view can be bookmarked, reloaded and shared with
 * the Back button. The returned query keeps its identity until the URL changes.
 *
 * The setter merges a patch into the current query and moves to the new URL (a new history entry, or with
 * `{ replace: true }` the current entry is rewritten, for changes that should not stack up in the Back
 * button, such as the search box while typing); it does nothing when the result is the query already in
 * effect. Put every change you want in one patch: two calls in the same event both start from the same
 * current query.
 */
export function useLibraryQuery(): [
  LibraryQuery,
  (patch: Partial<LibraryQuery>, options?: { replace?: boolean }) => void,
] {
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => parseLibraryQuery(params), [params]);
  const update = useCallback(
    (patch: Partial<LibraryQuery>, options?: { replace?: boolean }) => {
      const next = serializeLibraryQuery({ ...query, ...patch });
      if (next.toString() !== serializeLibraryQuery(query).toString()) setParams(next, { replace: options?.replace });
    },
    [query, setParams],
  );
  return [query, update];
}
