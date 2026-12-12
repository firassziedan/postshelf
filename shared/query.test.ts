import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GROUPINGS, normalizedQueryKey, parseLibraryQuery, serializeLibraryQuery } from './query.ts';
import { DEFAULT_QUERY } from './types.ts';
import type { LibraryQuery } from './types.ts';

test('the default query serializes to nothing', () => {
  assert.equal(serializeLibraryQuery(DEFAULT_QUERY).toString(), '');
  assert.deepEqual(parseLibraryQuery(new URLSearchParams()), DEFAULT_QUERY);
});

test('a fully populated query round-trips', () => {
  const full: LibraryQuery = {
    view: 'removed',
    q: 'طبخ @chef_ali #sea, "x"',
    kinds: ['tv', 'reel'],
    labelIds: [3, 1, 2],
    folderId: 7,
    savedFrom: 1_700_000_000,
    savedTo: 1_800_000_000,
    isPrivate: false,
    owner: 'chef.ali_99',
    sort: 'owner_asc',
    group: 'saved_week',
  };
  const params = serializeLibraryQuery(full);
  assert.deepEqual(
    [...params.keys()],
    ['view', 'q', 'kinds', 'labels', 'folder', 'from', 'to', 'private', 'account', 'sort', 'group'],
  );
  assert.equal(params.get('kinds'), 'tv,reel');
  assert.equal(params.get('labels'), '3,1,2');
  assert.deepEqual(parseLibraryQuery(new URLSearchParams(params.toString())), full);
});

test('the account filter is part of the URL; an empty or overlong account is no filter', () => {
  assert.equal(parseLibraryQuery(new URLSearchParams('account=rawi_notes_demo')).owner, 'rawi_notes_demo');
  assert.equal(parseLibraryQuery(new URLSearchParams('account=Rawi_Notes_Demo')).owner, 'rawi_notes_demo');
  assert.equal(parseLibraryQuery(new URLSearchParams('account=')).owner, null);
  assert.equal(parseLibraryQuery(new URLSearchParams(`account=${'a'.repeat(201)}`)).owner, null);
  assert.equal(serializeLibraryQuery({ ...DEFAULT_QUERY, owner: 'a.b' }).toString(), 'account=a.b');
});

test('the Downloaded view and the private filter are part of the URL', () => {
  const downloaded = parseLibraryQuery(new URLSearchParams('view=downloaded&private=1'));
  assert.equal(downloaded.view, 'downloaded');
  assert.equal(downloaded.isPrivate, true);
  assert.equal(parseLibraryQuery(new URLSearchParams('private=0')).isPrivate, false);
  assert.equal(parseLibraryQuery(new URLSearchParams()).isPrivate, null);
  for (const odd of ['yes', 'true', '', '2', '01', ' 1'])
    assert.equal(parseLibraryQuery(new URLSearchParams({ private: odd })).isPrivate, null, JSON.stringify(odd));

  for (const isPrivate of [true, false, null]) {
    const q: LibraryQuery = { ...DEFAULT_QUERY, view: 'downloaded', isPrivate };
    assert.deepEqual(parseLibraryQuery(new URLSearchParams(serializeLibraryQuery(q).toString())), q);
  }
  assert.equal(serializeLibraryQuery({ ...DEFAULT_QUERY, isPrivate: true }).toString(), 'private=1');
  assert.equal(serializeLibraryQuery({ ...DEFAULT_QUERY, isPrivate: false }).toString(), 'private=0');
});

test('every grouping round-trips, none (the default) is left out, and anything else reads as none', () => {
  for (const group of GROUPINGS) {
    const q: LibraryQuery = { ...DEFAULT_QUERY, group };
    const search = serializeLibraryQuery(q).toString();
    assert.equal(search, group === 'none' ? '' : `group=${group}`);
    assert.deepEqual(parseLibraryQuery(new URLSearchParams(search)), q, group);
  }
  assert.deepEqual(GROUPINGS, [
    'none', 'saved_day', 'saved_week', 'saved_month', 'saved_year', 'posted_month', 'posted_year', 'account', 'type',
    'watched', 'status',
  ]);
  assert.equal(DEFAULT_QUERY.group, 'none');
  for (const odd of ['', 'day', 'SAVED_DAY', 'saved_day ', '__proto__', 'toString', 'posted_day'])
    assert.equal(parseLibraryQuery(new URLSearchParams({ group: odd })).group, 'none', JSON.stringify(odd));
  assert.equal(parseLibraryQuery(new URLSearchParams('group=account&sort=saved_asc')).group, 'account');
});

test('only non-default fields are written', () => {
  assert.equal(serializeLibraryQuery({ ...DEFAULT_QUERY, view: 'all' }).toString(), 'view=all');
  assert.equal(serializeLibraryQuery({ ...DEFAULT_QUERY, savedFrom: 0 }).toString(), 'from=0');
  const asc = serializeLibraryQuery({ ...DEFAULT_QUERY, sort: 'saved_asc' });
  assert.equal(asc.toString(), 'sort=saved_asc');
});

test('invalid values fall back to defaults', () => {
  const q = parseLibraryQuery(new URLSearchParams('view=bogus&kinds=reel,foo&labels=x,3'));
  assert.equal(q.view, 'unwatched');
  assert.deepEqual(q.kinds, ['reel']);
  assert.deepEqual(q.labelIds, [3]);

  const junk = parseLibraryQuery(
    new URLSearchParams('sort=nope&folder=abc&from=-5&to=1.5&labels=0,-1,2,2,&kinds=,'),
  );
  assert.equal(junk.sort, 'saved_desc');
  assert.equal(junk.folderId, null);
  assert.equal(junk.savedFrom, null);
  assert.equal(junk.savedTo, null);
  assert.deepEqual(junk.labelIds, [2]);
  assert.deepEqual(junk.kinds, []);
});

test('parsing never shares arrays with DEFAULT_QUERY', () => {
  const q = parseLibraryQuery(new URLSearchParams());
  q.kinds.push('reel');
  q.labelIds.push(1);
  assert.deepEqual(DEFAULT_QUERY.kinds, []);
  assert.deepEqual(DEFAULT_QUERY.labelIds, []);
});

test('normalizedQueryKey: one key for a filter, whatever order its kinds and labels were given in', () => {
  const key = (search: string) => normalizedQueryKey(parseLibraryQuery(new URLSearchParams(search)));
  assert.equal(key('labels=3,1'), key('labels=1,3'));
  assert.equal(key('kinds=tv,reel&labels=10,9&view=all'), key('view=all&labels=9,10&kinds=reel,tv'));
  // Labels in numeric order (9 before 10), kinds in a fixed order, everything else as serializeLibraryQuery writes it.
  assert.equal(key('labels=10,9&kinds=tv,reel'), 'kinds=reel%2Ctv&labels=9%2C10');
  assert.equal(key(''), '', 'the default query');
  // Anything else that differs is another filter.
  assert.notEqual(key('labels=1,3'), key('labels=1,3&sort=saved_asc'));
  assert.notEqual(key('labels=1,3'), key('labels=1,3&view=all'));
  assert.notEqual(key('labels=1,3'), key('labels=1,3&group=saved_month'));
  assert.notEqual(key('labels=1'), key('labels=1,3'));
});

test('normalizedQueryKey leaves the query it is given as it was', () => {
  const q: LibraryQuery = { ...DEFAULT_QUERY, kinds: ['tv', 'reel'], labelIds: [3, 1] };
  normalizedQueryKey(q);
  assert.deepEqual(q.kinds, ['tv', 'reel']);
  assert.deepEqual(q.labelIds, [3, 1]);
});
