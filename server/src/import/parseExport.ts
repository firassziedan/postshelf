import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import chain from 'stream-chain';
import { parser } from 'stream-json';
import { pick } from 'stream-json/filters/pick.js';
import { streamArray } from 'stream-json/streamers/stream-array.js';
import type { PostKind } from '../../../shared/types.ts';
import { fixDeep } from '../text/mojibake.ts';
import { parseInstagramUrl } from './instagramUrl.ts';

export interface ParsedPost {
  shortcode: string;
  shortcodeRaw: string;
  url: string;
  kind: PostKind;
  caption: string;
  ownerUsername: string | null;
  ownerName: string | null;
  ownerUrl: string | null;
  hashtags: string[];
  brandPartners: string[];
  fbid: string | null;
  savedAt: number;
  raw: unknown;
}

export type ParsedItem =
  | { ok: true; post: ParsedPost }
  | { ok: false; reason: 'missing_url' | 'bad_url' | 'missing_timestamp' };

type Failure = Extract<ParsedItem, { ok: false }>;

export class ExportFormatError extends Error {
  readonly code = 'EXPORT_FORMAT';
  override name = 'ExportFormatError';
}

const NO_POSTS = 'No saved posts found in this file';
const NOT_AN_EXPORT = 'This does not look like an Instagram saved_posts export';
const BAD_JSON = 'The file is not valid JSON (truncated or corrupted?)';
const ZIP_ARCHIVE =
  'This is a ZIP archive: unzip it and import saved_posts.json, or use the Import page, which reads ZIPs';

// Newer exports are a bare array; older ones wrap the array under one of these keys.
const WRAPPER_KEYS = /^(saved_saved_media|saved_media|saved_posts)$/;
const OPEN_BRACKET = 0x5b;
const OPEN_BRACE = 0x7b;
const WHITESPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);

type Json = Record<string, unknown>;
type Row = Json[];
interface Group {
  title: unknown;
  rows: Row[];
}

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const records = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** The file's first byte that is not whitespace (null for none), and whether it starts as a ZIP archive does. */
async function sniff(filePath: string): Promise<{ first: number | null; zip: boolean }> {
  const handle = await open(filePath, 'r');
  try {
    const buf = Buffer.alloc(4096);
    let start = true;
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) return { first: null, zip: false };
      if (start && bytesRead >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) return { first: buf[0], zip: true }; // "PK"
      start = false;
      for (let i = 0; i < bytesRead; i++) if (!WHITESPACE.has(buf[i])) return { first: buf[i], zip: false };
    }
  } finally {
    await handle.close();
  }
}

/** Streams the posts of an Instagram saved-posts export (either dialect) one at a time. */
export async function* readSavedPosts(filePath: string): AsyncGenerator<ParsedItem> {
  const { first, zip } = await sniff(filePath);
  if (zip) throw new ExportFormatError(ZIP_ARCHIVE);
  if (first === null) throw new ExportFormatError(NO_POSTS);
  if (first !== OPEN_BRACKET && first !== OPEN_BRACE) throw new ExportFormatError(NOT_AN_EXPORT);

  // stream-chain leaves its members open when the chain is destroyed, so the file stream is closed here.
  const file = createReadStream(filePath);
  const stages: unknown[] = [file, parser()];
  if (first === OPEN_BRACE) stages.push(pick({ filter: WRAPPER_KEYS }));
  stages.push(streamArray());
  const pipeline = chain(stages as Parameters<typeof chain>[0]);

  let count = 0;
  try {
    for await (const { value } of pipeline as AsyncIterable<{ value: unknown }>) {
      count++;
      yield itemToPost(fixDeep(value));
    }
  } catch (err) {
    // I/O errors (ENOENT, EACCES, ...) keep their own message; everything else came from the parser.
    if (err instanceof ExportFormatError || (isRecord(err) && 'syscall' in err)) throw err;
    throw new ExportFormatError(BAD_JSON);
  } finally {
    file.destroy();
    pipeline.destroy();
  }
  if (count === 0) throw new ExportFormatError(NO_POSTS);
}

function itemToPost(item: unknown): ParsedItem {
  if (isRecord(item)) {
    if ('label_values' in item) return labelValuesItemToPost(item);
    if ('string_map_data' in item) return stringMapItemToPost(item);
  }
  throw new ExportFormatError(NOT_AN_EXPORT);
}

function identify(url: string | null, timestamp: unknown) {
  if (url === null) return { ok: false, reason: 'missing_url' } satisfies Failure;
  const link = parseInstagramUrl(url);
  if (link === null) return { ok: false, reason: 'bad_url' } satisfies Failure;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp))
    return { ok: false, reason: 'missing_timestamp' } satisfies Failure;
  return { ok: true, link, savedAt: timestamp } as const;
}

/** Current dialect: `label_values` holds URL/Caption entries and tag/owner/partner groups. */
export function labelValuesItemToPost(item: unknown): ParsedItem {
  const rec = isRecord(item) ? item : {};
  const entries = records(rec.label_values);
  const plain = entries.filter((e) => !Array.isArray(e.dict));
  const groups = entries.filter((e) => Array.isArray(e.dict)).map(toGroup);

  const url =
    nonEmpty(plain.find((e) => nonEmpty(e.href))?.href) ??
    nonEmpty(plain.find((e) => e.label === 'URL')?.value);
  const id = identify(url, rec.timestamp);
  if (!id.ok) return id;

  // English labels first; localized exports are recognised by position or by the shape of each group.
  const captionEntry =
    plain.find((e) => e.label === 'Caption') ??
    plain.find((e) => 'label' in e && 'value' in e && typeof e.href !== 'string');
  // Instagram always writes Hashtags, Owner, Brand partner in that order, empty groups included.
  const titled = groups.filter((g) => g.title !== undefined);
  const wide = groups.filter((g) => g.rows.some((r) => r.length >= 3));
  const roleGroup = (title: string, index: number, byShape: () => Group | undefined) =>
    groups.find((g) => g.title === title) ?? (titled.length === 3 ? titled[index] : byShape());
  const tagGroup = roleGroup('Hashtags', 0, () =>
    groups.find((g) => g.rows.length > 0 && g.rows.every((r) => r.length === 1)),
  );
  const ownerGroup = roleGroup('Owner', 1, () => wide[0]);
  const brandGroup = roleGroup('Brand partner', 2, () => wide[1]);
  const owner = person(ownerGroup?.rows[0] ?? []);

  return {
    ok: true,
    post: {
      shortcode: id.link.shortcode,
      shortcodeRaw: id.link.shortcodeRaw,
      url: id.link.url,
      kind: id.link.kind,
      caption: typeof captionEntry?.value === 'string' ? captionEntry.value : '',
      ownerUsername: owner.username,
      ownerName: owner.name,
      ownerUrl: owner.url,
      hashtags: hashtags(tagGroup),
      brandPartners: brandPartners(brandGroup),
      fbid: nonEmpty(rec.fbid),
      savedAt: id.savedAt,
      raw: item,
    },
  };
}

/** Older dialect: `title` is the owner username; `string_map_data` holds the saved link and time. */
export function stringMapItemToPost(item: unknown): ParsedItem {
  const rec = isRecord(item) ? item : {};
  const saved = (isRecord(rec.string_map_data) ? Object.values(rec.string_map_data) : [])
    .filter(isRecord)
    .find((e) => nonEmpty(e.href));
  const id = identify(nonEmpty(saved?.href), saved?.timestamp);
  if (!id.ok) return id;
  return {
    ok: true,
    post: {
      shortcode: id.link.shortcode,
      shortcodeRaw: id.link.shortcodeRaw,
      url: id.link.url,
      kind: id.link.kind,
      caption: '',
      ownerUsername: nonEmpty(rec.title),
      ownerName: null,
      ownerUrl: null,
      hashtags: [],
      brandPartners: [],
      fbid: null,
      savedAt: id.savedAt,
      raw: item,
    },
  };
}

function toGroup(entry: Json): Group {
  return { title: entry.title, rows: records(entry.dict).map((d) => records(d.dict)) };
}

/** Reads URL/Name/Username, each by English label, else by position 0/1/2 in a row of 3+ entries. */
function person(row: Row) {
  const field = (label: string, index: number) =>
    nonEmpty((row.find((e) => e.label === label) ?? (row.length >= 3 ? row[index] : undefined))?.value);
  return { url: field('URL', 0), name: field('Name', 1), username: field('Username', 2) };
}

function hashtags(group: Group | undefined): string[] {
  const tags = new Set<string>();
  for (const row of group?.rows ?? []) {
    const value = row[0]?.value;
    const tag = typeof value === 'string' ? value.trim().replace(/^#+/, '').toLowerCase() : '';
    if (tag !== '') tags.add(tag);
  }
  return [...tags];
}

function brandPartners(group: Group | undefined): string[] {
  const names = new Set<string>();
  for (const row of group?.rows ?? []) {
    const { username, name } = person(row);
    const partner = username ?? name;
    if (partner !== null) names.add(partner);
  }
  return [...names];
}
