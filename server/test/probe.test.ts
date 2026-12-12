import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { BridgeResponse, BridgeState } from '../../shared/instagram.ts';
import { mediaInfoPath } from '../src/instagram/feed.ts';
import { runProbe } from '../src/instagram/probe.ts';
import { recentRequests } from '../src/instagram/requestLog.ts';
import { shortcodeToPk } from '../src/instagram/shortcode.ts';
import { ValidationError } from '../src/library/errors.ts';
import { CHECKPOINT, harness, rows, track } from './support/pacerHarness.ts';
import type { Answer } from './support/pacerHarness.ts';

// The probe through the real pacer, with a fake clock and a scripted transport, and its CDN checks against a local
// stand-in for the CDN (the only origin its links point to).

const CAPTION = 'A very secret caption';
const USERNAME = 'secret_owner_name';
const FULL_NAME = 'Secret Full Name';

/** A local CDN: images are image/jpeg, videos video/mp4, both 300 bytes, with a CORP header. */
async function fakeCdn(t: TestContext) {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    const video = req.url?.includes('.mp4') ?? false;
    res.writeHead(req.headers.range ? 206 : 200, {
      'content-type': video ? 'video/mp4' : 'image/jpeg',
      'cross-origin-resource-policy': 'same-origin',
    });
    res.end(Buffer.alloc(300, 7));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `http://127.0.0.1:${port}`, seen };
}

const json = (body: unknown): BridgeResponse => ({
  status: 200,
  finalUrl: 'https://www.instagram.com/api/v1/feed/saved/posts/',
  redirected: false,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(body),
});

function fixtures(cdn: string, nowMs: number) {
  const oe = (hours: number) => Math.floor(nowMs / 1000 + hours * 3600).toString(16);
  const image = (name: string, hours: number) => ({
    media_type: 1,
    image_versions2: { candidates: [{ width: 1080, height: 1350, url: `${cdn}/v/${name}.jpg?oe=${oe(hours)}` }] },
  });
  const video = (name: string, imageHours: number, videoHours: number) => ({
    ...image(name, imageHours),
    media_type: 2,
    video_duration: 12.5,
    video_versions: [{ width: 720, height: 1280, url: `${cdn}/v/${name}.mp4?oe=${oe(videoHours)}` }],
  });
  const user = (isPrivate: boolean) => ({ username: USERNAME, full_name: FULL_NAME, is_private: isPrivate });
  const post = (code: string, media: object, takenAt: number) => ({
    code,
    taken_at: takenAt,
    user: user(false),
    caption: { text: CAPTION },
    ...media,
  });
  const page1 = {
    items: [
      { media: post('AAAAAAAAAAA', image('a', 6), 1_650_000_000), saved_at: 1_700_000_000, position: 3 },
      { media: post('BBBBBBBBBBB', video('b', 6, 3), 1_600_000_000), saved_at: 1_700_000_100, position: 2 },
      {
        media: post('CCCCCCCCCCC', { media_type: 8, carousel_media: [image('c1', 12), video('c2', 12, 4)] }, 1_640_000_000),
        saved_at: 1_700_000_200,
        position: 1,
      },
    ],
    num_results: 3,
    more_available: true,
    next_max_id: 'cursor-2',
    status: 'ok',
  };
  const page2 = {
    items: [{ media: post('DDDDDDDDDDD', image('d', 6), 1_660_000_000), saved_at: 1_690_000_000 }],
    num_results: 1,
    more_available: false,
    status: 'ok',
  };
  const info = { items: [{ ...post('EEEEEEEEEEE', image('e', 6), 1_500_000_000), user: user(true) }], num_results: 1, status: 'ok' };
  return { page1, page2, info };
}

const BRIDGE: BridgeState = {
  paired: true,
  connected: true,
  tabReady: true,
  extensionVersion: '0.2.0',
  igUserId: '111',
  boundAccount: '111',
  userAgent: 'Mozilla/5.0 Chrome/140.0 Test',
};

/** A pacer harness whose answers are set after it is made (the fixtures need its clock); the last one repeats. */
function service() {
  const answers: Answer[] = [];
  const h = harness((n) => answers[Math.min(n, answers.length - 1)]);
  const svc = {
    pacer: h.pacer,
    clock: h.clock,
    hub: { state: () => BRIDGE },
    recentRequests: (limit: number) => recentRequests(h.db, limit),
  };
  /** Runs the probe to its end, moving the fake clock along (the CDN checks run in real time meanwhile). */
  const run = async (opts: Parameters<typeof runProbe>[1]) => {
    const t = track(runProbe(svc, opts));
    for (let i = 0; !t.done && i < 5000; i++) await h.clock.advance(1000);
    assert.ok(t.done, 'the probe finished');
    if (t.error !== undefined) throw t.error;
    return t.value!;
  };
  return { ...h, answers, svc, run };
}

test('the probe reads the structure of saved-feed pages and media info, paced as background work', async (t) => {
  const cdn = await fakeCdn(t);
  const h = service();
  const at = h.clock.now();
  const { page1, page2, info } = fixtures(cdn.origin, at);
  h.answers.push(json(page1), json(page2), json(info));
  const report = await h.run({ feedPages: 3, mediaInfo: ['EEEEEEEEEEE'], testOrigin: cdn.origin });

  assert.equal(report.at, at);
  assert.equal(report.requests, 3);
  assert.equal(report.igUserIdReadable, true);
  assert.equal(report.stopped, null);
  assert.equal(report.pages.length, 2, 'the second page said there is no more');

  const [first, second] = report.pages;
  assert.deepEqual(first, {
    status: 200,
    ms: 500,
    itemCount: 3,
    moreAvailable: true,
    hasNextMaxId: true,
    pageKeys: ['items', 'more_available', 'next_max_id', 'num_results', 'status'],
    itemKeys: ['media', 'position', 'saved_at'],
    mediaKeys: [
      'caption',
      'carousel_media',
      'code',
      'image_versions2',
      'media_type',
      'taken_at',
      'user',
      'video_duration',
      'video_versions',
    ],
    savedTimeCandidates: [{ key: 'saved_at', value: 1_700_000_000 }],
    mediaTypes: { '1': 1, '2': 1, '8': 1 },
    oldestTakenAt: 1_600_000_000,
  });
  assert.equal(second.itemCount, 1);
  assert.equal(second.moreAvailable, false);
  assert.equal(second.hasNextMaxId, false);
  assert.deepEqual(report.mediaInfo, [{ shortcode: 'EEEEEEEEEEE', outcome: 'ok', status: 200, isPrivate: true }]);

  // Images: a 6, b 6, c1 12, c2's poster 12, d 6, e 6. Videos: b 3, c2 4.
  assert.deepEqual(report.expiryHours, {
    image: { min: 6, median: 6, max: 12 },
    video: { min: 3, median: 3.5, max: 4 },
  });

  // One image and one video link, the first 64 KiB of each, without and with a Referer.
  assert.deepEqual(report.cdn, [
    {
      kind: 'image',
      plain: { status: 206, contentType: 'image/jpeg', corp: 'same-origin', bytes: 300 },
      withReferer: { status: 206, contentType: 'image/jpeg', corp: 'same-origin', bytes: 300 },
    },
    {
      kind: 'video',
      plain: { status: 206, contentType: 'video/mp4', corp: 'same-origin', bytes: 300 },
      withReferer: { status: 206, contentType: 'video/mp4', corp: 'same-origin', bytes: 300 },
    },
  ]);
  assert.equal(cdn.seen.length, 4);
  assert.ok(cdn.seen.every((r) => r.headers.range === 'bytes=0-65535'));
  assert.deepEqual(
    cdn.seen.map((r) => r.headers.referer ?? null),
    [null, 'https://www.instagram.com/', null, 'https://www.instagram.com/'],
  );
  assert.ok(cdn.seen.every((r) => r.headers['user-agent'] === BRIDGE.userAgent));

  // Through the pacer's background lane, as probes: one at a time, at least the background gap apart.
  assert.deepEqual(
    h.calls.map((c) => c.path),
    [
      '/api/v1/feed/saved/posts/?count=50',
      '/api/v1/feed/saved/posts/?count=50&max_id=cursor-2',
      mediaInfoPath(shortcodeToPk('EEEEEEEEEEE')),
    ],
  );
  for (let i = 1; i < h.calls.length; i++) assert.ok(h.calls[i].start - h.calls[i - 1].start >= 6000, `request ${i} waited`);
  assert.deepEqual(
    rows(h.db).map((r) => [r.lane, r.kind]),
    [
      ['background', 'probe'],
      ['background', 'probe'],
      ['background', 'probe'],
    ],
  );

  const text = JSON.stringify(report);
  for (const secret of [CAPTION, USERNAME, FULL_NAME, cdn.origin, '127.0.0.1', '/v/', 'oe=', 'cursor-2'])
    assert.ok(!text.includes(secret), `the report holds no "${secret}"`);
});

test('a hard stop ends the probe at once: it says why, and asks nothing more', async (t) => {
  const cdn = await fakeCdn(t);
  const h = service();
  const { page1 } = fixtures(cdn.origin, h.clock.now());
  h.answers.push(json(page1), CHECKPOINT);
  const report = await h.run({ feedPages: 3, mediaInfo: ['EEEEEEEEEEE'], testOrigin: cdn.origin });

  assert.equal(report.requests, 2);
  assert.equal(report.pages.length, 2);
  assert.equal(report.pages[1].status, 400);
  assert.equal(report.pages[1].itemCount, 0);
  assert.deepEqual(report.mediaInfo, [], 'no media info after the stop');
  assert.deepEqual(report.cdn, [], 'and no CDN check');
  assert.match(report.stopped ?? '', /verify it's you/);
  assert.equal(h.pacer.status().pause?.kind, 'hard_stop');
  assert.equal(cdn.seen.length, 0);
});

test('a shortcode that is no post id is refused before any request', async () => {
  const h = service();
  h.answers.push(json({ items: [] }));
  await assert.rejects(
    // 64 letters of the shortcode alphabet's last digit: a pk of 116 digits, longer than any post id.
    h.run({ feedPages: 1, mediaInfo: ['EEEEEEEEEEE', 'z'.repeat(64)], testOrigin: null }),
    (err: unknown) => err instanceof ValidationError,
  );
  assert.equal(h.calls.length, 0);
});
