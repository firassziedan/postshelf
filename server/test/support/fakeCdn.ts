import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { TestContext } from 'node:test';

/** A small stand-in for a JPEG: the first bytes of one, then filler. */
export const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(296, 7)]);

export type FakeCdnRequest = { url: string; headers: IncomingHttpHeaders };

/**
 * A local CDN for tests, closed when the test ends. By default every path answers `JPEG_BYTES` as image/jpeg;
 * `answer` can reply differently (a status, a stall, a range of a video) and return true when it did. `seen` holds each
 * request.
 */
export async function fakeCdn(t: TestContext, answer?: (url: string, res: ServerResponse, req: IncomingMessage) => boolean) {
  const seen: FakeCdnRequest[] = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    if (answer?.(req.url ?? '', res, req)) return;
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': JPEG_BYTES.length });
    res.end(JPEG_BYTES);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { origin: `http://127.0.0.1:${port}`, seen };
}
