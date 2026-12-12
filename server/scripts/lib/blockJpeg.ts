// A tiny baseline JPEG encoder for made-up pictures (the mock Instagram's CDN, the demo library's thumbnails): no
// dependency, no canvas. Every 8×8 block is one flat colour, so only DC coefficients are coded (quantization 1, and an
// AC table that holds nothing but end-of-block). That makes a picture a grid of coloured squares: pixel art, one
// "pixel" per block, which any browser and image viewer decodes.

export type Rgb = readonly [r: number, g: number, b: number];

const DC_COUNTS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]; // the standard luminance DC table
const DC_SYMBOLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_COUNTS = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const AC_SYMBOLS = [0x00]; // end of block, coded as one 0 bit

/** Canonical Huffman codes for a table given as counts per code length (1–16) and its symbols in order. */
function huffmanCodes(counts: number[], symbols: number[]): Map<number, [code: number, length: number]> {
  const codes = new Map<number, [number, number]>();
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < counts[length - 1]; i++) codes.set(symbols[k++], [code++, length]);
    code <<= 1;
  }
  return codes;
}
const DC_CODES = huffmanCodes(DC_COUNTS, DC_SYMBOLS);
const EOB = huffmanCodes(AC_COUNTS, AC_SYMBOLS).get(0x00)!;

/** An HSL colour (hue in degrees, saturation and lightness 0–1) as 0–255 RGB. */
export function hslToRgb(hue: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const toYCbCr = ([r, g, b]: Rgb): number[] => [
  0.299 * r + 0.587 * g + 0.114 * b,
  128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
  128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
];

/** FNV-1a: a stable number for a string. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * A baseline JPEG `cols` × `rows` blocks of 8 px (so `8 * cols` px wide), block (col, row) painted `colorAt(col, row)`
 * (0–255 RGB; out-of-range values are clamped). Blocks are read row by row, left to right, each once.
 */
export function encodeBlockJpeg(cols: number, rows: number, colorAt: (col: number, row: number) => Rgb): Buffer {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 8191 || rows > 8191)
    throw new Error(`A block JPEG is 1–8191 blocks each way, not ${cols} × ${rows}`);
  const width = cols * 8;
  const height = rows * 8;

  const out: number[] = [];
  let acc = 0;
  let filled = 0;
  const put = (code: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) {
      acc = (acc << 1) | ((code >> i) & 1);
      if (++filled === 8) {
        out.push(acc);
        if (acc === 0xff) out.push(0x00); // byte stuffing
        acc = 0;
        filled = 0;
      }
    }
  };
  const previous = [0, 0, 0];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const levels = toYCbCr(colorAt(col, row));
      for (let c = 0; c < 3; c++) {
        const dc = Math.round(8 * (Math.min(255, Math.max(0, levels[c])) - 128));
        const diff = dc - previous[c];
        previous[c] = dc;
        const size = diff === 0 ? 0 : 32 - Math.clz32(Math.abs(diff));
        put(...DC_CODES.get(size)!);
        if (size > 0) put(diff > 0 ? diff : diff + (1 << size) - 1, size);
        put(...EOB);
      }
    }
  while (filled !== 0) put(1, 1); // pad the last byte with 1 bits

  const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const word = (n: number) => [n >> 8, n & 0xff];
  const header = [
    0xff, 0xd8,
    ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xdb, [0x00, ...new Array<number>(64).fill(1)]),
    ...segment(0xc0, [8, ...word(height), ...word(width), 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
    ...segment(0xc4, [0x00, ...DC_COUNTS, ...DC_SYMBOLS, 0x10, ...AC_COUNTS, ...AC_SYMBOLS]),
    ...segment(0xda, [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]),
  ];
  // Concatenated as buffers, not spread into one array: a large picture's scan has more bytes than a call may take.
  return Buffer.concat([Buffer.from(header), Buffer.from(out), Buffer.from([0xff, 0xd9])]);
}
