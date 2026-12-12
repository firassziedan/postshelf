import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { MAX_UPLOAD_BYTES } from '../../../shared/limits.ts';
import { extractSavedPostsFiles } from './zipExtract.ts';

/** A zip holding `entries` (path to text), built the way an Instagram export is laid out. */
async function zipOf(entries: Record<string, string>): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  for (const [path, text] of Object.entries(entries)) await writer.add(path, new TextReader(text));
  return writer.close();
}

test('extracts only saved_posts json files from a zip', async () => {
  const zip = await zipOf({
    'your_instagram_activity/saved/saved_posts.json': '[]',
    'your_instagram_activity/saved/saved_collections.json': '{}',
    'media/a.jpg': 'x',
  });
  const files = await extractSavedPostsFiles(zip);
  assert.deepEqual(
    files.map((f) => f.name),
    ['saved_posts.json'],
  );
  assert.equal(await files[0].text(), '[]');
});

test('zip without saved posts throws', async () => {
  const zip = await zipOf({ 'media/a.jpg': 'x', 'your_instagram_activity/saved/saved_collections.json': '{}' });
  await assert.rejects(extractSavedPostsFiles(zip), /No saved_posts.json found in this ZIP/);
});

test('numbered parts are all taken, in name order, and similar names are not', async () => {
  const zip = await zipOf({
    'saved/saved_posts_2.json': '[2]',
    'saved/saved_posts_10.json': '[10]',
    'saved/saved_posts_1.json': '[1]',
    'saved/old_saved_posts.json': '["no"]',
    'saved/saved_posts.json.bak': '["no"]',
    'saved_posts.json': '[0]',
  });
  const files = await extractSavedPostsFiles(zip);
  assert.deepEqual(
    files.map((f) => f.name),
    ['saved_posts.json', 'saved_posts_1.json', 'saved_posts_2.json', 'saved_posts_10.json'],
  );
  assert.deepEqual(await Promise.all(files.map((f) => f.text())), ['[0]', '[1]', '[2]', '[10]']);
});

test('the files are json files, so the server sees what a direct upload would send', async () => {
  const [file] = await extractSavedPostsFiles(await zipOf({ 'a/saved_posts.json': '[]' }));
  assert.equal(file.type, 'application/json');
});

test('Arabic and emoji text survive the trip through the zip', async () => {
  const text = JSON.stringify([{ caption: 'خبز عربي 🍞' }]);
  const [file] = await extractSavedPostsFiles(await zipOf({ 'a/saved_posts.json': text }));
  assert.equal(await file.text(), text);
});

test('something that is not a zip is refused in plain words', async () => {
  const notZip = new Blob([JSON.stringify([{ timestamp: 1 }])], { type: 'application/zip' });
  await assert.rejects(extractSavedPostsFiles(notZip), /not a readable ZIP/);
});

/** `zip` with the size its table of contents declares for every entry set to `size` (what a damaged ZIP can say). */
async function declaring(zip: Blob, size: number): Promise<Blob> {
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const view = new DataView(bytes.buffer);
  for (let at = 0; at + 46 <= bytes.length; at++)
    if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, size, true); // central directory: uncompressed size
  return new Blob([bytes], { type: 'application/zip' });
}

test('a saved_posts.json bigger than the upload limit is refused before it is unpacked', async () => {
  const zip = await zipOf({ 'your_instagram_activity/saved/saved_posts.json': '[]' });
  const huge = await declaring(zip, 3 * 1024 ** 3);
  await assert.rejects(extractSavedPostsFiles(huge), {
    message: 'saved_posts.json inside this ZIP is larger than the 2 GB upload limit, so it cannot be imported',
  });
  // Exactly at the limit is still allowed through to unpacking (where this damaged one then fails to read).
  await assert.rejects(extractSavedPostsFiles(await declaring(zip, MAX_UPLOAD_BYTES)), /not a readable ZIP/);
});
