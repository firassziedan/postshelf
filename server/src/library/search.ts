import { normalizeForSearch } from '../text/normalize.ts';

export interface ParsedSearch {
  /** Normalized words that must all appear in the post's text. */
  terms: string[];
  /** Lower-cased `@username` tokens; the post's owner must match every one. */
  owners: string[];
  /** Lower-cased `#hashtag` tokens (without the `#`); the post must carry every one. */
  tags: string[];
}

export interface SearchConditions {
  sql: string[];
  params: string[];
}

/**
 * Most terms, owners and tags (each) taken from a search box, and most label filters taken from a query:
 * every condition adds to the SQL expression tree, which SQLite limits to a depth of 1000.
 */
export const MAX_CONDITIONS = 32;

/** A search's MATCH expression for each FTS index (null: no term for it), and the terms neither index holds. */
export interface FtsMatches {
  trigram: string | null;
  words: string | null;
  plain: string[];
}

/** Terms this long or longer use the trigram index (substring match); shorter ones use word prefixes. */
const MIN_TRIGRAM_LENGTH = 3;

/** Splits what the user typed into free-text terms, `@owner` tokens and `#tag` tokens. */
export function parseSearch(q: string): ParsedSearch {
  const owners: string[] = [];
  const tags: string[] = [];
  const rest: string[] = [];
  // Invisible marks (RLM etc.) can precede the @ or # when typing on an Arabic keyboard. Other control
  // characters (NUL would cut an FTS phrase short) separate words, like the tab or newline they may be.
  for (const token of q.replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ').split(/\s+/)) {
    if (token.startsWith('@')) {
      const owner = token.replace(/^@+/, '').toLowerCase();
      if (owner !== '') owners.push(owner);
    } else if (token.startsWith('#')) {
      const tag = token.replace(/^#+/, '').toLowerCase();
      if (tag !== '') tags.push(tag);
    } else {
      rest.push(token);
    }
  }
  const terms = normalizeForSearch(rest.join(' ')).split(' ').filter((t) => t !== '');
  return {
    terms: terms.slice(0, MAX_CONDITIONS),
    owners: owners.slice(0, MAX_CONDITIONS),
    tags: tags.slice(0, MAX_CONDITIONS),
  };
}

/** Wraps text as an FTS5 string literal, so no query syntax inside it is ever interpreted. */
const ftsPhrase = (text: string): string => `"${text.replaceAll('"', '""')}"`;

/**
 * The FTS5 MATCH expressions for a search's free-text terms: one for the trigram index (terms of three characters or
 * more, as substrings) and one for the word index (shorter terms, as word prefixes), each null when no term needs it,
 * plus the terms no index holds (emoji or punctuation only). Every phrase is a quoted literal, joined with AND, so FTS5
 * intersects the matches itself: two words cost one lookup, not two full subqueries.
 */
export function ftsMatches(terms: readonly string[]): FtsMatches {
  const trigram: string[] = [];
  const words: string[] = [];
  const plain: string[] = [];
  for (const term of terms) {
    if ([...term].length >= MIN_TRIGRAM_LENGTH) {
      trigram.push(ftsPhrase(term));
      continue;
    }
    // A trigram index cannot match fewer than three characters; use word prefixes instead.
    const word = term.replace(/[^\p{L}\p{N}]/gu, '');
    // Emoji or punctuation only (😂, ++, ?!): no index holds it as a word, so it is looked for as it is. Dropping it
    // would turn the search into no search at all, the whole library.
    if (word === '') plain.push(term);
    else words.push(`${ftsPhrase(word)}*`);
  }
  const all = (phrases: string[]) => (phrases.length === 0 ? null : phrases.join(' AND '));
  return { trigram: all(trigram), words: all(words), plain };
}

/**
 * SQL conditions (over the `posts` table) and bound parameters for a search box value.
 * Every user-supplied value is bound as a parameter, and every FTS5 argument is a quoted
 * string literal (or a quoted prefix), so FTS syntax typed into the box cannot raise an error.
 */
export function buildSearchConditions(q: string): SearchConditions {
  const { terms, owners, tags } = parseSearch(q);
  const sql: string[] = [];
  const params: string[] = [];
  const { trigram, words, plain } = ftsMatches(terms);
  // The unary plus keeps SQLite from driving the query from the match list, which reads every match's (fat) row and
  // then sorts them: it walks posts_list in saved order instead and checks each id against the matches, with no table
  // access and no sort. That needs posts_list (migration v5) to cover the rest of the query.
  if (trigram !== null) {
    sql.push('+posts.id IN (SELECT rowid FROM posts_fts_tri WHERE posts_fts_tri MATCH ?)');
    params.push(trigram);
  }
  if (words !== null) {
    sql.push('+posts.id IN (SELECT rowid FROM posts_fts_words WHERE posts_fts_words MATCH ?)');
    params.push(words);
  }
  for (const term of plain) {
    sql.push('instr(posts.search_text, ?) > 0'); // a scan, but of one column
    params.push(term);
  }
  for (const owner of owners) {
    sql.push('lower(posts.owner_username) = ?');
    params.push(owner);
  }
  for (const tag of tags) {
    sql.push('EXISTS (SELECT 1 FROM post_hashtags h WHERE h.post_id = posts.id AND h.tag = ?)');
    params.push(tag);
  }
  return { sql, params };
}
