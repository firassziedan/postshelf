import { encodeBlockJpeg, hash, hslToRgb } from '../lib/blockJpeg.ts';
import type { Rgb } from '../lib/blockJpeg.ts';
import type { Theme } from './content.ts';

// The demo library's pictures: soft pixel art, one "pixel" per 8×8 block of the JPEG (see blockJpeg.ts). Each picture
// is a two- or three-colour gradient with one simple subject drawn from the account's theme (a plate, a vinyl record,
// mountains, a code editor…), its colours, sizes and positions drawn from the seed (a shortcode), so the same seed
// always gives the same bytes. Reels are 9:16 like the app's tiles, photos 4:5.

/** Blocks across and down: 504 × 896 px for a reel, 512 × 640 px for a photo. */
export const ART_SIZE = { tall: { cols: 63, rows: 112 }, photo: { cols: 64, rows: 80 } } as const;

/** A small seeded random source (mulberry32): the same seed gives the same numbers. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Canvas = { cols: number; rows: number; px: Rgb[] };

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const hsl = (hue: number, s: number, l: number): Rgb => hslToRgb(((hue % 360) + 360) % 360, s, l);

/** Paints the blocks whose centres lie in [x0, x1) × [y0, y1) (the whole canvas by default); null leaves one as it is. */
function fill(
  canvas: Canvas,
  paint: (x: number, y: number, current: Rgb) => Rgb | null,
  [x0, y0, x1, y1] = [0, 0, canvas.cols, canvas.rows],
): void {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(canvas.rows, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(canvas.cols, Math.ceil(x1)); x++) {
      const i = y * canvas.cols + x;
      const next = paint(x + 0.5, y + 0.5, canvas.px[i]);
      if (next !== null) canvas.px[i] = next;
    }
}

/** A disc (or, with `inner`, a ring) centred at (cx, cy), in blocks. */
const disc = (c: Canvas, cx: number, cy: number, r: number, color: Rgb, inner = 0) =>
  fill(
    c,
    (x, y) => {
      const d = Math.hypot(x - cx, y - cy);
      return d <= r && d >= inner ? color : null;
    },
    [cx - r, cy - r, cx + r + 1, cy + r + 1],
  );
/** An ellipse centred at (cx, cy) with radii rx and ry, in blocks. */
const oval = (c: Canvas, cx: number, cy: number, rx: number, ry: number, color: Rgb) =>
  fill(c, (x, y) => (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 ? color : null), [cx - rx, cy - ry, cx + rx + 1, cy + ry + 1]);
const rect = (c: Canvas, x0: number, y0: number, x1: number, y1: number, color: Rgb) =>
  fill(c, (x, y) => (x >= x0 && x < x1 && y >= y0 && y < y1 ? color : null), [x0 - 1, y0 - 1, x1 + 1, y1 + 1]);
/** A mountain: a triangle on the line y = `base`, peak at (px, py), sloping `slope` blocks down per block across. */
const peak = (c: Canvas, px: number, py: number, base: number, slope: number, color: Rgb) =>
  fill(c, (x, y) => (y >= py + Math.abs(x - px) * slope && y < base ? color : null));

// ------------------------------------------------------------------------------------------------------------------
// One subject per theme. `w` and `h` are the canvas in blocks, `m` its shorter side, `cy` where the subject sits.
// ------------------------------------------------------------------------------------------------------------------

type Scene = { c: Canvas; rnd: () => number; hue: number; w: number; h: number; m: number; cy: number };

function plate({ c, rnd, hue, w, m, cy }: Scene): void {
  const r = m * (0.3 + rnd() * 0.08);
  disc(c, w / 2 + 1.5, cy + 2, r, hsl(hue, 0.35, 0.22)); // shadow
  disc(c, w / 2, cy, r, hsl(hue + 30, 0.25, 0.93));
  disc(c, w / 2, cy, r * 0.72, hsl(hue + 10, 0.65, 0.5));
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2;
    const d = rnd() * r * 0.55;
    disc(c, w / 2 + Math.cos(a) * d, cy + Math.sin(a) * d, 1.2 + rnd() * 1.6, hsl(95 + rnd() * 40, 0.55, 0.38));
  }
}

function cup({ c, rnd, hue, w, m, cy }: Scene): void {
  const cw = m * 0.42;
  const top = cy - cw * 0.45;
  oval(c, w / 2 + 1, top + cw * 1.1, cw * 0.85, cw * 0.17, hsl(hue, 0.4, 0.22)); // shadow
  oval(c, w / 2, top + cw * 1.05, cw * 0.85, cw * 0.17, hsl(hue, 0.2, 0.9)); // saucer
  rect(c, w / 2 - cw / 2, top, w / 2 + cw / 2, top + cw * 1.05, hsl(hue + 180, 0.35, 0.92));
  disc(c, w / 2 + cw / 2 + 1, top + cw * 0.45, cw * 0.28, hsl(hue + 180, 0.35, 0.92), cw * 0.15); // handle
  rect(c, w / 2 - cw / 2 + 1, top, w / 2 + cw / 2 - 1, top + 2, hsl(hue + 5, 0.5, 0.25)); // coffee
  for (let s = 0; s < 3; s++) {
    const x0 = w / 2 - cw / 4 + (s * cw) / 4;
    for (let y = top - 3; y > top - cw * 0.9; y--)
      rect(c, x0 + Math.sin(y / 2.2 + s + rnd() * 0.3) * 1.5, y, x0 + Math.sin(y / 2.2 + s) * 1.5 + 1, y + 1, hsl(hue, 0.2, 0.96));
  }
}

function landscape({ c, rnd, hue, w, h }: Scene): void {
  const horizon = h * (0.58 + rnd() * 0.1);
  disc(c, w * (0.25 + rnd() * 0.5), horizon - h * (0.12 + rnd() * 0.12), w * 0.13, hsl(30 + rnd() * 25, 0.95, 0.75));
  for (let i = 0; i < 3; i++)
    peak(c, w * (0.15 + i * 0.35 + rnd() * 0.15), horizon - h * (0.08 + rnd() * 0.12), horizon + 1, 0.55 + rnd() * 0.4, hsl(hue + 200, 0.3, 0.32 - i * 0.04));
  fill(c, (_x, y) => (y >= horizon ? mix(hsl(hue + 190, 0.55, 0.45), hsl(hue + 210, 0.6, 0.22), (y - horizon) / (h - horizon)) : null));
  for (let y = horizon + 2; y < h; y += 3 + Math.floor(rnd() * 3)) {
    const x0 = rnd() * w * 0.7;
    rect(c, x0, y, x0 + w * (0.1 + rnd() * 0.2), y + 1, hsl(hue + 190, 0.5, 0.62));
  }
}

function shapes({ c, rnd, hue, w, h, m }: Scene): void {
  const colors = [hsl(hue, 0.75, 0.55), hsl(hue + 120, 0.6, 0.5), hsl(hue + 220, 0.7, 0.35)];
  disc(c, w * (0.3 + rnd() * 0.4), h * (0.3 + rnd() * 0.15), m * (0.22 + rnd() * 0.08), colors[0]);
  const rx = w * (0.15 + rnd() * 0.3);
  const ry = h * (0.45 + rnd() * 0.1);
  rect(c, rx, ry, rx + m * 0.45, ry + m * 0.35, colors[1]);
  peak(c, w * (0.45 + rnd() * 0.3), h * (0.55 + rnd() * 0.1), h * 0.85, 1, colors[2]);
}

function dumbbell({ c, rnd, hue, w, m, cy }: Scene): void {
  const bar = hsl(hue, 0.08, 0.88);
  const plateColor = hsl(hue + 170 + rnd() * 40, 0.65, 0.5);
  const half = m * (0.34 + rnd() * 0.05);
  oval(c, w / 2, cy + m * 0.3, half * 0.95, m * 0.035, hsl(hue + 10, 0.35, 0.3)); // shadow on the floor
  rect(c, w / 2 - half, cy - 1, w / 2 + half, cy + 1, bar);
  for (const side of [-1, 1]) {
    const x = w / 2 + side * half * 0.7;
    rect(c, x - 2.5, cy - m * 0.19, x + 2.5, cy + m * 0.19, plateColor);
    rect(c, x + side * 3 - 1.5, cy - m * 0.13, x + side * 3 + 1.5, cy + m * 0.13, mix(plateColor, [0, 0, 0], 0.3));
    rect(c, x - 2.5, cy - m * 0.19, x + 2.5, cy - m * 0.19 + 1, mix(plateColor, [255, 255, 255], 0.35)); // highlight
  }
}

function record({ c, rnd, hue, w, m, cy }: Scene): void {
  const r = m * (0.36 + rnd() * 0.06);
  disc(c, w / 2, cy, r, hsl(hue, 0.15, 0.1));
  for (let g = 0.5; g < 0.95; g += 0.12) disc(c, w / 2, cy, r * g + 0.4, hsl(hue, 0.15, 0.2), r * g - 0.4);
  disc(c, w / 2, cy, r * 0.32, hsl(hue + 150, 0.75, 0.6));
  disc(c, w / 2, cy, 1.1, hsl(hue, 0.15, 0.1));
}

function buildings({ c, rnd, hue, w, h }: Scene): void {
  let x = -rnd() * 4;
  while (x < w) {
    const bw = 7 + Math.floor(rnd() * 9);
    const top = h * (0.25 + rnd() * 0.4);
    const wall = hsl(hue + 20, 0.12, 0.35 + rnd() * 0.3);
    rect(c, x, top, x + bw - 1, h, wall);
    for (let wy = top + 2; wy < h - 3; wy += 3)
      for (let wx = x + 1.5; wx < x + bw - 2.5; wx += 2.5)
        if (rnd() < 0.7) rect(c, wx, wy, wx + 1, wy + 1, rnd() < 0.35 ? hsl(45, 0.9, 0.72) : mix(wall, [255, 255, 255], 0.25));
    x += bw;
  }
}

function lens({ c, rnd, hue, w, m, cy }: Scene): void {
  const r = m * (0.34 + rnd() * 0.06);
  disc(c, w / 2, cy, r, hsl(hue, 0.1, 0.14));
  disc(c, w / 2, cy, r * 0.84, hsl(hue, 0.1, 0.28), r * 0.78);
  fill(c, (x, y) => {
    const d = Math.hypot(x - w / 2, y - cy);
    return d < r * 0.62 ? mix(hsl(hue + 200, 0.7, 0.45), hsl(hue + 280, 0.6, 0.15), d / (r * 0.62)) : null;
  });
  disc(c, w / 2 - r * 0.22, cy - r * 0.22, r * 0.12, hsl(hue, 0.2, 0.92));
}

function editor({ c, rnd, hue, w, h }: Scene): void {
  const x0 = w * 0.1;
  const x1 = w * 0.9;
  const y0 = h * 0.22;
  const y1 = h * 0.78;
  rect(c, x0 + 1, y0 + 1.5, x1 + 1, y1 + 1.5, hsl(hue, 0.4, 0.12)); // shadow
  rect(c, x0, y0, x1, y1, hsl(hue + 220, 0.25, 0.14));
  rect(c, x0, y0, x1, y0 + 4, hsl(hue + 220, 0.2, 0.24));
  [[0, 0.75, 0.6], [45, 0.85, 0.55], [130, 0.6, 0.45]].forEach(([dh, s, l], i) =>
    rect(c, x0 + 2 + i * 3, y0 + 1, x0 + 4 + i * 3, y0 + 3, hslToRgb(dh, s, l)),
  );
  const syntax = [hsl(hue + 300, 0.6, 0.7), hsl(hue + 40, 0.7, 0.68), hsl(hue + 160, 0.5, 0.65), hsl(hue + 220, 0.1, 0.7)];
  let indent = 0;
  for (let y = y0 + 7; y < y1 - 3; y += 3) {
    indent = Math.max(0, Math.min(3, indent + (rnd() < 0.3 ? 1 : rnd() < 0.3 ? -1 : 0)));
    let x = x0 + 3 + indent * 3;
    const end = x + (x1 - x0) * (0.25 + rnd() * 0.5);
    while (x < Math.min(end, x1 - 3)) {
      const len = 2 + Math.floor(rnd() * 6);
      rect(c, x, y, Math.min(x + len, x1 - 3), y + 1, syntax[Math.floor(rnd() * syntax.length)]);
      x += len + 1;
    }
  }
}

function plant({ c, rnd, hue, w, h, m }: Scene): void {
  const potTop = h * 0.68;
  const pw = m * 0.3;
  fill(c, (x, y) => {
    const t = (y - potTop) / (h * 0.2);
    return t >= 0 && t <= 1 && Math.abs(x - w / 2) <= pw * (1 - t * 0.25) ? hsl(hue + 15, 0.5, 0.5 - t * 0.12) : null;
  });
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (rnd() - 0.5) * 2.2;
    const len = m * (0.25 + rnd() * 0.25);
    for (let s = 0; s <= len; s += 0.8)
      rect(c, w / 2 + Math.cos(a) * s, potTop - 1 - Math.sin(-a) * s, w / 2 + Math.cos(a) * s + 1, potTop - Math.sin(-a) * s, hsl(110, 0.4, 0.3));
    disc(c, w / 2 + Math.cos(a) * len, potTop - 1 - Math.sin(-a) * len, 2.5 + rnd() * 2.5, hsl(95 + rnd() * 50, 0.55, 0.35 + rnd() * 0.15));
  }
}

const PAINTERS: Record<Theme, { draw: (scene: Scene) => void; hues: [number, number]; light: number }> = {
  cooking: { draw: plate, hues: [5, 45], light: 0.62 },
  coffee: { draw: cup, hues: [20, 40], light: 0.5 },
  travel: { draw: landscape, hues: [330, 400], light: 0.7 },
  design: { draw: shapes, hues: [0, 360], light: 0.9 },
  fitness: { draw: dumbbell, hues: [140, 200], light: 0.6 },
  music: { draw: record, hues: [250, 320], light: 0.55 },
  architecture: { draw: buildings, hues: [180, 230], light: 0.78 },
  photography: { draw: lens, hues: [20, 60], light: 0.7 },
  coding: { draw: editor, hues: [180, 260], light: 0.45 },
  plants: { draw: plant, hues: [60, 110], light: 0.85 },
};

/**
 * The picture for `seed` (a shortcode, or `<shortcode>/<slide>` for a carousel's other slides): `tall` for a reel's
 * 9:16, otherwise a photo's 4:5. The same arguments always give the same JPEG bytes.
 */
export function paintPicture(seed: string, theme: Theme, tall: boolean): Buffer {
  const { cols, rows } = tall ? ART_SIZE.tall : ART_SIZE.photo;
  const rnd = seededRandom(hash(`${theme}:${seed}`));
  const { draw, hues, light } = PAINTERS[theme];
  const hue = hues[0] + rnd() * (hues[1] - hues[0]);
  // The background: a diagonal blend of two near colours, and a third that rises from the bottom.
  const a = hsl(hue, 0.55, light);
  const b = hsl(hue + 25 + rnd() * 30, 0.5, light - 0.12);
  const ground = hsl(hue - 20, 0.45, Math.max(0.2, light - 0.3));
  const c: Canvas = { cols, rows, px: new Array<Rgb>(cols * rows).fill(a) };
  fill(c, (x, y) => {
    const t = (x / cols) * 0.35 + (y / rows) * 0.65;
    const base = mix(a, b, t);
    return y / rows > 0.7 ? mix(base, ground, ((y / rows - 0.7) / 0.3) * 0.6) : base;
  });
  draw({ c, rnd, hue, w: cols, h: rows, m: Math.min(cols, rows), cy: rows * (tall ? 0.5 : 0.48) });
  // A soft vignette and a little grain, so the flat blocks read as a picture rather than as a chart.
  const grain = seededRandom(hash(`grain:${seed}`));
  fill(c, (x, y, px) => {
    const dx = (x / cols - 0.5) * 2;
    const dy = (y / rows - 0.5) * 2;
    const shade = 1 - 0.18 * Math.min(1, (dx * dx + dy * dy) / 2) + (grain() - 0.5) * 0.04;
    return [px[0] * shade, px[1] * shade, px[2] * shade];
  });
  return encodeBlockJpeg(cols, rows, (x, y) => c.px[y * cols + x]);
}
