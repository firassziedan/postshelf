import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_QUERY } from '../../../shared/types.ts';
import { canonicalPostLink, libraryLink, postIdOf, postLink, profileLink, triageLink } from './libraryLink.ts';

test('the default library is the bare root', () => {
  assert.deepEqual(libraryLink(DEFAULT_QUERY), { pathname: '/', search: '' });
});

test('a query becomes the root with its non-default parts in the search string', () => {
  const link = libraryLink({ ...DEFAULT_QUERY, view: 'all', folderId: 3, labelIds: [1, 2] });
  assert.equal(link.pathname, '/');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(link.search)), { view: 'all', folder: '3', labels: '1,2' });
});

test('a profile opens the library on every saved post of the account, with no other filter', () => {
  assert.deepEqual(profileLink('chef.ali'), { pathname: '/', search: 'view=all&account=chef.ali' });
});

/** A post as a tile has it: its library id and its Instagram code. */
const post = { id: 42, shortcode: 'DeqVE3EZnHH' };

test('a post opens at /p/<its library id>, never its Instagram code, and keeps the library search', () => {
  assert.deepEqual(postLink(post, '?view=all&folder=3'), { pathname: '/p/42', search: '?view=all&folder=3' });
  assert.deepEqual(postLink(post, ''), { pathname: '/p/42', search: '' });
});

test('the post route takes an id or, from a link made before A19, a shortcode, as the server reads them', () => {
  assert.equal(postIdOf('42'), 42);
  assert.equal(postIdOf('999999999999999'), 999_999_999_999_999);
  for (const key of ['DeqVE3EZnHH', '0', '042', '4.2', '-4', '1234567890123456', ''])
    assert.equal(postIdOf(key), null, `${key} is read as a shortcode`);
});

test('a post opened at its shortcode moves to its id once it has loaded, keeping the search', () => {
  assert.deepEqual(canonicalPostLink('DeqVE3EZnHH', post, '?view=all&q=pasta'), {
    pathname: '/p/42',
    search: '?view=all&q=pasta',
  });
  // A shortcode made only of digits is found by the server's second lookup: the address still moves to the id.
  assert.deepEqual(canonicalPostLink('12345', post, ''), { pathname: '/p/42', search: '' });
  assert.equal(canonicalPostLink('42', post, '?view=all'), null, 'already at its id: the address stays');
});

test('triage opens at /triage with the library query, so a folder or a label plays as a list', () => {
  assert.deepEqual(triageLink(DEFAULT_QUERY), { pathname: '/triage', search: '' });
  const link = triageLink({ ...DEFAULT_QUERY, folderId: 3, sort: 'saved_asc' });
  assert.equal(link.pathname, '/triage');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(link.search)), { folder: '3', sort: 'saved_asc' });
});
