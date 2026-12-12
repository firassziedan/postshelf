import { normalizeForSearch } from '../../../shared/searchText.ts';

// The folding lives in shared/, so that the web app searches its own lists (the Profiles page) the same way.
export { normalizeForSearch };

export function buildSearchText(p: {
  caption: string;
  ownerUsername: string | null;
  ownerName: string | null;
  hashtags: readonly string[];
  note: string;
}): string {
  return [p.caption, p.ownerUsername ?? '', p.ownerName ?? '', p.hashtags.join(' '), p.note]
    .map(normalizeForSearch)
    .join('\n');
}
