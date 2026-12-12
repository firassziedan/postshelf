import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Renders the app's PNG icons and favicon.ico from the logo's two SVG sources, with headless Chrome (nothing else on
// the Mac rasterizes SVG). The results are committed; run this only when the logo changes:
//
//   node web/scripts/render-icons.ts
//
// public/favicon.svg is the rounded logo (icon-192, icon-512, favicon.ico). icons/icon-full-bleed.svg is the same
// logo with square corners and the bookmark drawn at 85% size, for places that mask or round the icon themselves
// (apple-touch-icon, icon-maskable-512).

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const web = fileURLToPath(new URL('..', import.meta.url));
const rounded = readFileSync(join(web, 'public/favicon.svg'), 'utf8');
const fullBleed = readFileSync(join(web, 'icons/icon-full-bleed.svg'), 'utf8');

const work = mkdtempSync(join(tmpdir(), 'render-icons-'));

/** Rasterizes an SVG to a transparent-background PNG of exactly size × size pixels. */
function render(svg: string, size: number, name: string): Buffer {
  const page = join(work, `${name}.html`);
  const png = join(work, `${name}.png`);
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  );
  execFileSync(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      // A throwaway profile, so this never attaches to a Chrome the user has open.
      `--user-data-dir=${join(work, 'profile')}`,
      `--window-size=${size},${size}`,
      `--screenshot=${png}`,
      `file://${page}`,
    ],
    { stdio: 'ignore' },
  );
  return readFileSync(png);
}

/** An .ico file holding one PNG image: the 6-byte ICONDIR, one 16-byte ICONDIRENTRY, then the PNG itself. */
function ico(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(size, 6); // width
  header.writeUInt8(size, 7); // height
  header.writeUInt8(0, 8); // no palette
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14); // image size
  header.writeUInt32LE(header.length, 18); // image offset
  return Buffer.concat([header, png]);
}

try {
  const out = (file: string, data: Buffer) => writeFileSync(join(web, 'public', file), data);
  out('icon-192.png', render(rounded, 192, 'icon-192'));
  out('icon-512.png', render(rounded, 512, 'icon-512'));
  out('favicon.ico', ico(render(rounded, 32, 'favicon-32'), 32));
  out('apple-touch-icon.png', render(fullBleed, 180, 'apple-touch-icon'));
  out('icon-maskable-512.png', render(fullBleed, 512, 'icon-maskable-512'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
