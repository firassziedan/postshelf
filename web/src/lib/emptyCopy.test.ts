import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { EMPTY_VIEW, emptyCopy } from './emptyCopy.ts';

const sentence = ({ lead, search, tail }: ReturnType<typeof emptyCopy>) => `${lead}${search === null ? '' : `“${search}”`}${tail}`;

test('an empty view with nothing narrowing it says what the view is for, and offers nothing wider', () => {
  const caughtUp = emptyCopy({ ...DEFAULT_QUERY, view: 'unwatched' }, false);
  assert.equal(caughtUp.title, 'All caught up');
  assert.equal(sentence(caughtUp), EMPTY_VIEW.unwatched);
  assert.equal(caughtUp.showAll, null);
  const watched = emptyCopy({ ...DEFAULT_QUERY, view: 'watched' }, false);
  assert.equal(watched.title, 'No posts match');
  assert.equal(sentence(watched), EMPTY_VIEW.watched);
  assert.equal(watched.showAll, null);
});

test('a search that finds nothing in a view names the view and echoes the search, and offers to search all posts', () => {
  const copy = emptyCopy({ ...DEFAULT_QUERY, view: 'unwatched', q: 'وصفة' }, true);
  assert.equal(copy.title, 'No posts match');
  assert.equal(copy.search, 'وصفة');
  assert.equal(sentence(copy), 'Nothing in Unwatched matches “وصفة”.');
  assert.equal(copy.showAll, 'Search all posts');
  assert.equal(sentence(emptyCopy({ ...DEFAULT_QUERY, view: 'removed', q: 'pasta' }, true)), 'Nothing in Removed from Instagram matches “pasta”.');
});

test('with other filters on as well the sentence says so', () => {
  const copy = emptyCopy({ ...DEFAULT_QUERY, view: 'watched', q: 'pasta', kinds: ['reel'] }, true);
  assert.equal(sentence(copy), 'Nothing in Watched matches “pasta” with these filters.');
  assert.equal(copy.showAll, 'Search all posts');
});

test('filters without a search: the view is named, and the wider look is not called a search', () => {
  const copy = emptyCopy({ ...DEFAULT_QUERY, view: 'unwatched', folderId: 4 }, true);
  assert.equal(copy.search, null);
  assert.equal(sentence(copy), 'Nothing in Unwatched fits all of these filters.');
  assert.equal(copy.showAll, 'Look in all posts');
});

test('in All there is nothing wider to look in', () => {
  const searched = emptyCopy({ ...DEFAULT_QUERY, view: 'all', q: 'pasta' }, true);
  assert.equal(sentence(searched), 'Nothing matches “pasta”.');
  assert.equal(searched.showAll, null);
  const filtered = emptyCopy({ ...DEFAULT_QUERY, view: 'all', isPrivate: true }, true);
  assert.equal(sentence(filtered), 'Nothing fits all of these filters.');
  assert.equal(filtered.showAll, null);
});
