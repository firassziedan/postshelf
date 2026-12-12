import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { MAX_IMPORT_FILES, prepareImportFiles } from './importFiles.ts';

const json = (name: string, text = '[]') => new File([text], name, { type: 'application/json' });

async function zipFile(name: string, entries: Record<string, string>): Promise<File> {
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  for (const [path, text] of Object.entries(entries)) await writer.add(path, new TextReader(text));
  return new File([await writer.close()], name, { type: 'application/zip' });
}

test('json files are uploaded as they are', async () => {
  const a = json('saved_posts.json');
  const b = json('saved_posts_1.json');
  const ready = await prepareImportFiles([a, b]);
  assert.equal(ready[0], a, 'the very same files: nothing is copied or read');
  assert.equal(ready[1], b);
});

test('a zip is opened here and only its saved posts go on', async () => {
  const zip = await zipFile('instagram-export.zip', {
    'your_instagram_activity/saved/saved_posts.json': '["real"]',
    'media/photo.jpg': 'not uploaded',
  });
  const opened: string[] = [];
  const ready = await prepareImportFiles([zip], (name) => opened.push(name));
  assert.deepEqual(
    ready.map((f) => f.name),
    ['saved_posts.json'],
  );
  assert.equal(await ready[0].text(), '["real"]');
  assert.deepEqual(opened, ['instagram-export.zip'], 'the page can say which zip it is reading');
});

test('zip and json files can be chosen together; the extension is read in any letter case', async () => {
  const zip = await zipFile('Export.ZIP', { 'x/saved_posts.json': '[1]' });
  const ready = await prepareImportFiles([json('Other.JSON'), zip]);
  assert.deepEqual(
    ready.map((f) => f.name),
    ['Other.JSON', 'saved_posts.json'],
  );
});

test('anything else is refused by name, before anything is read or sent', async () => {
  await assert.rejects(
    prepareImportFiles([json('saved_posts.json'), new File(['<html>'], 'saved_posts.html')]),
    /"saved_posts.html" is not an export file.*saved_posts\.json.*ZIP/s,
  );
  await assert.rejects(prepareImportFiles([new File([''], 'photos')]), /"photos" is not an export file/);
});

test('a zip with no saved posts says so and what to do about it', async () => {
  const zip = await zipFile('export.zip', { 'your_instagram_activity/saved/saved_posts.html': '<html>' });
  await assert.rejects(prepareImportFiles([zip]), /^Error: No saved_posts\.json found in this ZIP.*JSON format/s);
});

test('a damaged zip keeps the extractor message', async () => {
  const bad = new File(['not a zip at all'], 'export.zip', { type: 'application/zip' });
  await assert.rejects(prepareImportFiles([bad]), /not a readable ZIP/);
});

test('more files than the server takes are refused up front', async () => {
  const many = Array.from({ length: MAX_IMPORT_FILES + 1 }, (_, i) => json(`saved_posts_${i}.json`));
  await assert.rejects(prepareImportFiles(many), new RegExp(`at most ${MAX_IMPORT_FILES} `));
  assert.equal((await prepareImportFiles(many.slice(0, MAX_IMPORT_FILES))).length, MAX_IMPORT_FILES);
});
