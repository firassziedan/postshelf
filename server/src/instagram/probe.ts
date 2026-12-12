import type { CdnCheck, IgRequestEntry, ProbeReport, Spread } from '../../../shared/instagram.ts';
import type { BridgeHub } from '../bridge/hub.ts';
import { isAllowedJobPath } from '../bridge/protocol.ts';
import { ValidationError } from '../library/errors.ts';
import { cdnFetch } from './cdn.ts';
import { IgHardStopError, IgRequestError, IgUnavailableError } from './errors.ts';
import { mediaInfoPath, parseMediaInfo, parseSavedFeedPage, savedFeedPath } from './feed.ts';
import { isRecord, urlExpiresAt } from './media.ts';
import type { ParsedMedia } from './media.ts';
import type { IgResult } from './pacer.ts';
import type { InstagramService } from './service.ts';
import { shortcodeToPk } from './shortcode.ts';

// The probe looks at how Instagram answers, for Settings' Test connection and the live spike (Task 23): which fields
// a saved-feed page and its items have, how long media links last, and what the CDN answers. Its report is structure
// only (spec §11): it never copies a caption, a link or a user name out of an answer.

/** What the probe needs of the Instagram service; an `InstagramService` has all of it. */
export type ProbeService = Pick<InstagramService, 'pacer' | 'clock' | 'recentRequests'> & { hub: Pick<BridgeHub, 'state'> };

export type ProbeOptions = {
  feedPages: 1 | 2 | 3;
  /** Shortcodes to ask media info for, after the feed pages. */
  mediaInfo: string[];
  /** The local stand-in for the CDN, from the config (tests and the mock). */
  testOrigin?: string | null;
  /** Aborts what is still to come, e.g. when the caller went away. */
  signal?: AbortSignal;
};

type Page = ProbeReport['pages'][number];

// Feed-item fields that may say when a post was saved, if Instagram sends one at all.
const SAVED_TIME_KEY = /sav|bookmark|_at$|time/i;
const SHORTCODE = /^[A-Za-z0-9_-]{1,64}$/;
const CDN_RANGE = 'bytes=0-65535';
const CDN_BYTES = 65_536;
const LOG_ROWS = 200;
const HOUR_MS = 3_600_000;
const NOT_FETCHED: CdnCheck = { status: 0, contentType: null, corp: null, bytes: 0 };

const sortedKeys = (objects: Record<string, unknown>[]): string[] => [...new Set(objects.flatMap((o) => Object.keys(o)))].sort();
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const tenths = (value: number) => Math.round(value * 10) / 10;

/** The least, middle and greatest of `values`, to a tenth. */
function spread(values: number[]): Spread {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { min: tenths(sorted[0]), median: tenths(median), max: tenths(sorted[sorted.length - 1]) };
}

/** The shape of one saved-feed page (`data` is null when there was no answer to read), with its log row's status. */
function describePage(data: unknown, row: IgRequestEntry | null): Page {
  const page = isRecord(data) ? data : {};
  const items = Array.isArray(page.items) ? page.items : [];
  const entries = items.filter(isRecord);
  const medias = entries.map((entry) => entry.media).filter(isRecord);
  const candidates = new Map<string, number>();
  for (const entry of entries)
    for (const [key, value] of Object.entries(entry))
      if (SAVED_TIME_KEY.test(key) && isNumber(value) && !candidates.has(key)) candidates.set(key, value);
  const mediaTypes: Record<string, number> = {};
  for (const media of medias) {
    const type = isNumber(media.media_type) ? String(media.media_type) : 'other';
    mediaTypes[type] = (mediaTypes[type] ?? 0) + 1;
  }
  const takenAt = medias.map((media) => media.taken_at).filter(isNumber);
  const nextMaxId = page.next_max_id;
  return {
    status: row?.status ?? 0,
    ms: row?.ms ?? 0,
    itemCount: items.length,
    moreAvailable: typeof page.more_available === 'boolean' ? page.more_available : null,
    hasNextMaxId: (typeof nextMaxId === 'string' && nextMaxId !== '') || isNumber(nextMaxId),
    pageKeys: Object.keys(page).sort(),
    itemKeys: sortedKeys(entries),
    mediaKeys: sortedKeys(medias),
    savedTimeCandidates: [...candidates].map(([key, value]) => ({ key, value })),
    mediaTypes,
    oldestTakenAt: takenAt.length > 0 ? Math.min(...takenAt) : null,
  };
}

/** How many bytes `res` has, reading at most `limit` and dropping the rest. */
async function readUpTo(res: Response, limit: number): Promise<number> {
  let bytes = 0;
  if (res.body === null) return 0;
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    if (bytes >= limit) break; // leaving the loop cancels the rest of the download
  }
  return Math.min(bytes, limit);
}

/**
 * Runs the probe: up to `feedPages` saved-feed pages (following `next_max_id` while there are more), then media info
 * for each shortcode, then one image and one video link from those answers fetched from the CDN, without and with a
 * Referer. Every Instagram request goes through the pacer's background lane as a `probe`. When Instagram stops the
 * requests (or the pacer cannot send one), the probe stops there: `stopped` says why, and nothing more is asked of
 * Instagram or the CDN. A shortcode that is no post id is refused before anything is sent.
 */
export async function runProbe(svc: ProbeService, opts: ProbeOptions): Promise<ProbeReport> {
  const infoPaths = opts.mediaInfo.map((code) => {
    const path = SHORTCODE.test(code) ? mediaInfoPath(shortcodeToPk(code)) : '';
    if (!isAllowedJobPath(path)) throw new ValidationError("Each shortcode to probe must be a post's shortcode");
    return { code, path };
  });

  const at = svc.clock.now();
  const report: ProbeReport = {
    at,
    requests: 0,
    igUserIdReadable: false,
    pages: [],
    mediaInfo: [],
    expiryHours: { image: null, video: null },
    cdn: [],
    stopped: null,
  };
  const media: ParsedMedia[] = [];
  let answered = 0;

  /**
   * The log row of the request that started at or after `since`, if it was sent: one request runs at a time, and two
   * never start in the same millisecond (the pacer keeps seconds between them), so a row is never used twice.
   */
  let lastRowAt = -Infinity;
  const rowSince = (since: number): IgRequestEntry | null => {
    const [row] = svc.recentRequests(1);
    if (row === undefined || row.kind !== 'probe' || row.at < since || row.at <= lastRowAt) return null;
    lastRowAt = row.at;
    return row;
  };
  /** One paced request: its answer (null when it got none) and its log row (null when it was never sent). */
  const ask = async (path: string): Promise<{ result: IgResult | null; row: IgRequestEntry | null }> => {
    const since = svc.clock.now();
    try {
      const result = await svc.pacer.request({ lane: 'background', kind: 'probe', path }, opts.signal);
      answered += 1;
      return { result, row: rowSince(since) };
    } catch (err) {
      if (!(err instanceof IgUnavailableError || err instanceof IgHardStopError || err instanceof IgRequestError)) throw err;
      report.stopped = err.message;
      return { result: null, row: rowSince(since) };
    }
  };

  let cursor: string | null = null;
  for (let n = 0; n < opts.feedPages && report.stopped === null; n++) {
    const { result, row } = await ask(savedFeedPath(cursor));
    if (row === null) break; // never sent: nothing to describe
    const data = result?.type === 'ok' ? result.data : null;
    report.pages.push(describePage(data, row));
    const page = parseSavedFeedPage(data);
    media.push(...page.items.map((item) => item.media));
    if (!page.moreAvailable || page.nextMaxId === null) break;
    cursor = page.nextMaxId;
  }
  for (const { code, path } of infoPaths) {
    if (report.stopped !== null) break;
    const { result, row } = await ask(path);
    if (row === null) break;
    const parsed = result?.type === 'ok' ? parseMediaInfo(result.data) : null;
    if (parsed !== null) media.push(parsed);
    report.mediaInfo.push({ shortcode: code, outcome: row.outcome, status: row.status, isPrivate: parsed?.owner?.isPrivate ?? null });
  }

  report.requests = svc.recentRequests(LOG_ROWS).filter((row) => row.kind === 'probe' && row.at >= at).length;
  // The bridge hands on an answer only once it knows its account, so any answer means the id was readable.
  report.igUserIdReadable = answered > 0 || svc.hub.state().igUserId !== null;

  const items = media.flatMap((m) => m.items);
  const hoursLeft = (url: string | null): number[] => {
    const expires = url === null ? null : urlExpiresAt(url);
    return expires === null ? [] : [tenths((expires * 1000 - at) / HOUR_MS)];
  };
  report.expiryHours = {
    image: spread(items.flatMap((item) => hoursLeft(item.imageUrl))),
    video: spread(items.flatMap((item) => hoursLeft(item.videoUrl))),
  };
  if (report.stopped !== null) return report;

  const check = async (url: string, sendReferer: boolean): Promise<CdnCheck> => {
    try {
      const { userAgent } = svc.hub.state();
      const res = await cdnFetch(url, { userAgent, testOrigin: opts.testOrigin ?? null, range: CDN_RANGE, sendReferer, signal: opts.signal });
      const contentType = res.headers.get('content-type');
      const corp = res.headers.get('cross-origin-resource-policy');
      return { status: res.status, contentType, corp, bytes: await readUpTo(res, CDN_BYTES) };
    } catch {
      return NOT_FETCHED; // refused or unreachable: the report says so with status 0
    }
  };
  const links: { kind: 'image' | 'video'; url: string | undefined }[] = [
    { kind: 'image', url: (items.find((item) => item.type === 'image') ?? items[0])?.imageUrl },
    { kind: 'video', url: items.find((item) => item.videoUrl !== null)?.videoUrl ?? undefined },
  ];
  for (const { kind, url } of links)
    if (url !== undefined) report.cdn.push({ kind, plain: await check(url, false), withReferer: await check(url, true) });
  return report;
}
