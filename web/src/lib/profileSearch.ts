import { normalizeForSearch } from '../../../shared/searchText.ts';
import type { ProfileSummary } from '../../../shared/types.ts';

export type ProfileSort = 'most' | 'az';

/**
 * The profiles a search shows, in `sort` order: those whose username or display name holds the search, folded as the
 * library's search folds text (so "طبخ" finds "الطَّبْخ", and case is ignored); a leading `@` is the username's own.
 * An empty search shows them all. `profiles` comes most saved first, and is left as it is.
 */
export function searchProfiles(profiles: readonly ProfileSummary[], search: string, sort: ProfileSort): ProfileSummary[] {
  const needle = normalizeForSearch(search.replace(/^\s*@/, ''));
  const found =
    needle === ''
      ? [...profiles]
      : profiles.filter(
          (p) => normalizeForSearch(p.username).includes(needle) || (p.name !== null && normalizeForSearch(p.name).includes(needle)),
        );
  if (sort === 'az') found.sort((a, b) => (a.username < b.username ? -1 : a.username > b.username ? 1 : 0));
  return found;
}
