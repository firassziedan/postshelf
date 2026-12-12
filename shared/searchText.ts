/**
 * Folds text for search: strips diacritics, tatweel and invisible format characters (RLM/LRM, ZWJ/ZWNJ,
 * bidi embeddings, BOM), unifies Arabic alef forms (via NFKD mark removal), ة -> ه and ى -> ي,
 * lower-cases and collapses whitespace.
 */
export function normalizeForSearch(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/\p{Cf}/gu, '')
    .replace(/ـ/g, '')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
