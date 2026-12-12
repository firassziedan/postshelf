import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProfileSummary } from '../../../shared/types.ts';
import { searchProfiles } from './profileSearch.ts';

const profiles: ProfileSummary[] = [
  { username: 'cairo_archive_demo', name: 'Cairo Old Photos 🍉', count: 600 },
  { username: 'rawi_notes_demo', name: 'دفتر راوي | rawi_notes_demo', count: 340 },
  { username: 'chef_ali', name: 'مطبخ علي', count: 12 },
  { username: 'zed', name: null, count: 3 },
];
const names = (list: ProfileSummary[]) => list.map((p) => p.username);

test('an empty search keeps every profile, most saved first', () => {
  assert.deepEqual(names(searchProfiles(profiles, '  ', 'most')), ['cairo_archive_demo', 'rawi_notes_demo', 'chef_ali', 'zed']);
});

test('a search finds the username or the display name, ignoring case, a leading @ and Arabic marks', () => {
  assert.deepEqual(names(searchProfiles(profiles, 'PHOTOS', 'most')), ['cairo_archive_demo']);
  assert.deepEqual(names(searchProfiles(profiles, '@zed', 'most')), ['zed']);
  assert.deepEqual(names(searchProfiles(profiles, 'راوي', 'most')), ['rawi_notes_demo']);
  assert.deepEqual(names(searchProfiles(profiles, 'مَطْبَخ', 'most')), ['chef_ali']);
  assert.deepEqual(searchProfiles(profiles, 'nobody', 'most'), []);
});

test('A to Z orders by username, and the list given is left as it was', () => {
  assert.deepEqual(names(searchProfiles(profiles, '', 'az')), ['cairo_archive_demo', 'chef_ali', 'rawi_notes_demo', 'zed']);
  assert.equal(profiles[0]?.username, 'cairo_archive_demo');
});
