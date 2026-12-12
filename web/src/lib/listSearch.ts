import { serializeLibraryQuery } from '../../../shared/query.ts';
import type { LibraryQuery } from '../../../shared/types.ts';

/** The browser's time zone, an IANA name; '' when it cannot say (the server then reads dates in UTC). */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return '';
  }
}

/**
 * The search string of a request for the list `query` describes (its ids, its triage position): the query, and when
 * it is grouped the browser's time zone as `tz`, which the server reads the groups' days and months in (G3). An
 * ungrouped list's request is the query alone, as before.
 */
export function listSearch(query: LibraryQuery): string {
  const params = serializeLibraryQuery(query);
  if (query.group !== 'none') {
    const zone = browserTimeZone();
    if (zone !== '') params.set('tz', zone);
  }
  return params.toString();
}
