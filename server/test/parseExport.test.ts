import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  ExportFormatError,
  labelValuesItemToPost,
  readSavedPosts,
  stringMapItemToPost,
} from '../src/import/parseExport.ts';
import type { ParsedItem } from '../src/import/parseExport.ts';

const fx = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const all = async (f: string) => {
  const out: ParsedItem[] = [];
  for await (const i of readSavedPosts(fx(f))) out.push(i);
  return out;
};

test('label_values dialect', async () => {
  const items = await all('labelvalues.json');
  assert.equal(items.length, 4);
  const [a, b, c, d] = items;
  assert.ok(a.ok && b.ok && c.ok);
  assert.deepEqual(d, { ok: false, reason: 'missing_url' });
  assert.equal(a.post.shortcode, 'DEMOreel001');
  assert.equal(a.post.kind, 'reel');
  assert.equal(a.post.url, 'https://www.instagram.com/reel/DEMOreel001/');
  assert.equal(a.post.caption, 'Plans vs. Reality 😂\n#SeaDemo #DemoTa #sea #summer');
  assert.equal(a.post.ownerUsername, 'seademo');
  assert.equal(a.post.ownerName, 'Sĩ Demo');
  assert.equal(a.post.ownerUrl, null);
  assert.deepEqual(a.post.hashtags, ['sea', 'seademo', 'summer', 'demota']);
  assert.deepEqual(a.post.brandPartners, []);
  assert.equal(a.post.savedAt, 1700000000);
  assert.equal(a.post.fbid, '17900000000000001');
  assert.equal(b.post.caption, '✨\nBy @moon.sketch.demo & @demo.photographer'); // duplicated Caption entry counted once
  assert.equal(c.post.ownerUsername, null);
  assert.equal(c.post.ownerName, null);
  assert.equal(c.post.ownerUrl, null);
  assert.equal(c.post.caption, '');
  assert.deepEqual(c.post.hashtags, []);
  assert.equal(c.post.shortcode, 'EmptyOwner1');
  assert.equal(c.post.kind, 'post');
});

test('raw is the repaired source element', async () => {
  const [a] = await all('labelvalues.json');
  assert.ok(a.ok);
  const raw = a.post.raw as { fbid: string; label_values: { value?: string }[] };
  assert.equal(raw.fbid, '17900000000000001');
  assert.equal(raw.label_values[1].value, 'Plans vs. Reality 😂\n#SeaDemo #DemoTa #sea #summer');
});

test('string_map_data dialect', async () => {
  const [x] = await all('stringmap.json');
  assert.ok(x.ok);
  assert.equal(x.post.shortcode, 'OldFmt001');
  assert.equal(x.post.url, 'https://www.instagram.com/p/OldFmt001/');
  assert.equal(x.post.ownerUsername, 'some_user');
  assert.equal(x.post.savedAt, 1600000000);
  assert.equal(x.post.caption, '');
  assert.deepEqual(x.post.hashtags, []);
  assert.equal(x.post.fbid, null);
});

test('localized labels parse structurally', async () => {
  const [english] = await all('labelvalues.json');
  const [x] = await all('localized.json');
  assert.ok(english.ok && x.ok);
  assert.deepEqual({ ...x.post, raw: null }, { ...english.post, raw: null }); // same post, any language
  assert.equal(x.post.ownerUsername, 'seademo');
  assert.equal(x.post.ownerName, 'Sĩ Demo');
  assert.deepEqual(x.post.hashtags, ['sea', 'seademo', 'summer', 'demota']);
  assert.ok(x.post.caption.startsWith('Plans vs. Reality'));
});

for (const f of ['not_saved_posts.json', 'unrelated_array.json', 'truncated.json'])
  test(`rejects ${f}`, async () => {
    await assert.rejects(all(f), ExportFormatError);
  });

test('rejections explain what is wrong with the file', async () => {
  const reject = (f: string, message: string) =>
    assert.rejects(all(f), { name: 'ExportFormatError', code: 'EXPORT_FORMAT', message });
  await reject('not_saved_posts.json', 'No saved posts found in this file');
  await reject('unrelated_array.json', 'This does not look like an Instagram saved_posts export');
  await reject('truncated.json', 'The file is not valid JSON (truncated or corrupted?)');
});

test('an unreadable file keeps its I/O error', async () => {
  await assert.rejects(all('does_not_exist.json'), { code: 'ENOENT' });
});

test('wrapper keys, leading whitespace and empty files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'parse-export-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = (code: string) => ({
    title: 'u',
    string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/${code}/`, timestamp: 1 } },
  });
  const write = async (name: string, text: string) => {
    const path = join(dir, name);
    await writeFile(path, text);
    return path;
  };
  const read = async (path: string) => {
    const out: ParsedItem[] = [];
    for await (const i of readSavedPosts(path)) out.push(i);
    return out;
  };
  for (const key of ['saved_saved_media', 'saved_media', 'saved_posts']) {
    const text = JSON.stringify({ [key]: [entry('AAA'), entry('BBB')] });
    const items = await read(await write(`${key}.json`, text));
    assert.deepEqual(items.map((i) => i.ok && i.post.shortcode), ['AAA', 'BBB']);
  }
  const padded = await write('ws.json', `\n \t\r\n  [${JSON.stringify(entry('CCC'))}]`);
  assert.equal((await read(padded)).length, 1);
  await assert.rejects(read(await write('empty.json', '')), { code: 'EXPORT_FORMAT' });
  await assert.rejects(read(await write('empty_array.json', '[]')), { code: 'EXPORT_FORMAT' });
  // The whole ZIP that Instagram sends, given where its JSON was expected: say so, and what to do instead.
  const zip = 'This is a ZIP archive: unzip it and import saved_posts.json, or use the Import page, which reads ZIPs';
  for (const [name, bytes] of [['export.zip', 'PK\u0003\u0004rest'], ['empty.zip', 'PK\u0005\u0006']])
    await assert.rejects(read(await write(name, bytes)), { code: 'EXPORT_FORMAT', message: zip }, name);
  await assert.rejects(read(await write('pk.json', ' PK')), { message: 'This does not look like an Instagram saved_posts export' });
});

test('the file is closed when the consumer stops early or the file turns out corrupt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'parse-export-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const row = (i: number) => ({
    title: 'u',
    string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/P${i}/`, timestamp: 1 } },
  });
  const text = JSON.stringify(Array.from({ length: 10000 }, (_, i) => row(i)));
  const whole = join(dir, 'whole.json');
  const cut = join(dir, 'cut.json');
  await writeFile(whole, text);
  await writeFile(cut, text.slice(0, -40)); // valid for a long while, then ends mid-array

  const openFiles = () => readdirSync('/dev/fd').length;
  const settled = async (expected: number) => {
    for (let i = 0; i < 100 && openFiles() > expected; i++) await setTimeout(10);
    return openFiles();
  };
  const baseline = openFiles();
  for (let i = 0; i < 5; i++) {
    for await (const item of readSavedPosts(whole)) {
      assert.ok(item.ok);
      break;
    }
    await assert.rejects(
      (async () => {
        for await (const item of readSavedPosts(cut)) assert.ok(item.ok);
      })(),
      { code: 'EXPORT_FORMAT' },
    );
  }
  assert.equal(await settled(baseline), baseline);
});

test('items that cannot be imported are reported, not thrown', () => {
  const url = 'https://www.instagram.com/p/ABC/';
  const link = { label: 'URL', value: url, href: url };
  const failed = (reason: string) => ({ ok: false, reason });
  assert.equal(labelValuesItemToPost({ timestamp: 1, label_values: [link] }).ok, true);
  const valueOnly = { label: 'URL', value: url };
  assert.equal(labelValuesItemToPost({ timestamp: 1, label_values: [valueOnly] }).ok, true);
  const foreign = { ...link, value: '', href: 'https://example.com/p/ABC/' };
  assert.deepEqual(labelValuesItemToPost({ timestamp: 1, label_values: [foreign] }), failed('bad_url'));
  assert.deepEqual(labelValuesItemToPost({ label_values: [link] }), failed('missing_timestamp'));
  const textual = { timestamp: '1', label_values: [link] };
  assert.deepEqual(labelValuesItemToPost(textual), failed('missing_timestamp'));
  for (const junk of [null, 42, 'x', [], {}, { label_values: 'no' }])
    assert.deepEqual(labelValuesItemToPost(junk), failed('missing_url'));
  assert.deepEqual(stringMapItemToPost({ title: 'u', string_map_data: {} }), failed('missing_url'));
  assert.deepEqual(stringMapItemToPost(null), failed('missing_url'));
  const noTimestamp = { title: 'u', string_map_data: { 'Saved on': { href: url } } };
  assert.deepEqual(stringMapItemToPost(noTimestamp), failed('missing_timestamp'));
});

test('owner url, brand partners and hashtag cleanup', async () => {
  const [, b] = await all('labelvalues.json');
  assert.ok(b.ok);
  assert.equal(b.post.ownerName, 'demo wall');
  assert.equal(b.post.ownerUsername, 'demo_wall_shop');
  assert.ok(b.post.ownerUrl?.startsWith('https://shop.example.com/'));

  const tag = (value: string) => ({ dict: [{ label: 'Name', value }], title: '' });
  const person = (username: string) => ({
    dict: [
      { label: 'URL', value: '' },
      { label: 'Name', value: 'N' },
      { label: 'Username', value: username },
    ],
    title: '',
  });
  const link = 'https://www.instagram.com/p/ABC/';
  const result = labelValuesItemToPost({
    timestamp: 1,
    label_values: [
      { label: 'URL', value: link, href: link },
      { dict: [tag('#Sea'), tag('sea'), tag(' #SEA '), tag(''), tag('الطبخ')], title: 'Hashtags' },
      { dict: [person('owner')], title: 'Owner' },
      { dict: [person('brand_a'), person('brand_a'), person('brand_b')], title: 'Brand partner' },
    ],
  });
  assert.ok(result.ok);
  assert.deepEqual(result.post.hashtags, ['sea', 'الطبخ']);
  assert.deepEqual(result.post.brandPartners, ['brand_a', 'brand_b']);
  assert.equal(result.post.ownerUsername, 'owner');
});

const postUrl = 'https://www.instagram.com/p/ABC/';
const itemOf = (...groups: unknown[]) =>
  labelValuesItemToPost({
    timestamp: 1,
    label_values: [{ label: 'URL', value: postUrl, href: postUrl }, ...groups],
  });
const tagRow = (value: string) => ({ dict: [{ label: 'Name', value }], title: '' });
const personRow = (labels: string[], username: string) => ({
  dict: [
    { label: labels[0], value: 'https://owner.example/' },
    { label: labels[1], value: 'Owner N' },
    { label: labels[2], value: username },
  ],
  title: '',
});

test('owner and brand partner rows fall back field by field when only some labels are localized', () => {
  const rows = [
    ['URL', 'Name', 'Username'],
    ['URL', 'Nombre', 'Nombre de usuario'],
    ['URL', 'Name', 'Benutzername'],
    ['Link', 'Name', 'Username'],
    ['رابط', 'الاسم', 'اسم المستخدم'],
  ];
  for (const labels of rows) {
    const owner = itemOf({ dict: [personRow(labels, 'seademo')], title: 'Owner' });
    assert.ok(owner.ok, labels.join());
    assert.equal(owner.post.ownerUrl, 'https://owner.example/', labels.join());
    assert.equal(owner.post.ownerName, 'Owner N', labels.join());
    assert.equal(owner.post.ownerUsername, 'seademo', labels.join());
    const brand = itemOf({ dict: [personRow(labels, 'brand_user')], title: 'Brand partner' });
    assert.ok(brand.ok);
    assert.deepEqual(brand.post.brandPartners, ['brand_user'], labels.join());
  }
  // a row with fewer than three entries and no known label has nothing to go by
  const shortRow = { dict: [{ label: 'x', value: 'a' }, { label: 'y', value: 'b' }], title: '' };
  const result = itemOf({ dict: [shortRow], title: 'Owner' });
  assert.ok(result.ok);
  assert.deepEqual(
    [result.post.ownerUrl, result.post.ownerName, result.post.ownerUsername],
    [null, null, null],
  );
});

test('group roles are assigned by position when the item has exactly three titled groups', () => {
  const arabicLabels = ['رابط', 'الاسم', 'اسم المستخدم'];
  const variants = [
    { titles: ['Hashtags', 'Owner', 'Brand partner'], labels: ['URL', 'Name', 'Username'] },
    { titles: ['الوسوم', 'المالك', 'شريك'], labels: arabicLabels },
    { titles: ['Etiquetas', 'Propietario', 'Socio'], labels: ['URL', 'Nombre', 'Nombre de usuario'] },
  ];
  for (const { titles, labels } of variants) {
    // empty Owner, non-empty Brand partner: the partner must not be promoted to owner
    const noOwner = itemOf(
      { dict: [tagRow('sea')], title: titles[0] },
      { dict: [], title: titles[1] },
      { dict: [personRow(labels, 'brand_user')], title: titles[2] },
    );
    assert.ok(noOwner.ok, titles.join());
    assert.equal(noOwner.post.ownerUsername, null, titles.join());
    assert.equal(noOwner.post.ownerName, null, titles.join());
    assert.equal(noOwner.post.ownerUrl, null, titles.join());
    assert.deepEqual(noOwner.post.brandPartners, ['brand_user'], titles.join());
    assert.deepEqual(noOwner.post.hashtags, ['sea'], titles.join());

    // empty Hashtags and empty Owner
    const onlyBrand = itemOf(
      { dict: [], title: titles[0] },
      { dict: [], title: titles[1] },
      { dict: [personRow(labels, 'brand_user')], title: titles[2] },
    );
    assert.ok(onlyBrand.ok);
    assert.equal(onlyBrand.post.ownerUsername, null, titles.join());
    assert.deepEqual(onlyBrand.post.brandPartners, ['brand_user'], titles.join());
    assert.deepEqual(onlyBrand.post.hashtags, [], titles.join());

    // everything present
    const full = itemOf(
      { dict: [tagRow('sea')], title: titles[0] },
      { dict: [personRow(labels, 'owner_user')], title: titles[1] },
      { dict: [personRow(labels, 'brand_user')], title: titles[2] },
    );
    assert.ok(full.ok);
    assert.equal(full.post.ownerUsername, 'owner_user', titles.join());
    assert.deepEqual(full.post.brandPartners, ['brand_user'], titles.join());
  }
});

test('the width heuristic still applies when there are not exactly three titled groups', () => {
  const labels = ['رابط', 'الاسم', 'اسم المستخدم'];
  const result = itemOf(
    { dict: [tagRow('sea'), tagRow('sun')], title: 'الوسوم' },
    { dict: [personRow(labels, 'owner_user')], title: 'المالك' },
  );
  assert.ok(result.ok);
  assert.equal(result.post.ownerUsername, 'owner_user');
  assert.deepEqual(result.post.hashtags, ['sea', 'sun']);
  assert.deepEqual(result.post.brandPartners, []);
});
