import { PAGE_SIZE } from '../api/keys.ts';

/** The least width a tile is meant to have; the grid gets as many columns of that width as fit (two at least). */
const TILE_MIN_WIDTH = 180;
const GAP = 10;

/** Space between the grid's content and the edge of its scrolling area. */
export const GRID_PADDING = 12;

export const columnsFor = (width: number): number => Math.max(2, Math.floor(width / TILE_MIN_WIDTH));

/** Sizes in pixels for a grid whose content area is `width` wide. Tiles are 9:16. */
export function gridMetrics(width: number) {
  const columns = columnsFor(width);
  const tileWidth = Math.max(0, (width - GAP * (columns - 1)) / columns);
  const tileHeight = (tileWidth * 16) / 9;
  return { columns, gap: GAP, tileWidth, tileHeight, rowHeight: tileHeight + GAP };
}

/** The list windows (see PAGE_SIZE) that hold posts `first` to `last`, limited to a list of `total` posts. */
export function pagesForRange(first: number, last: number, total: number): number[] {
  const from = Math.max(0, first);
  const to = Math.min(last, total - 1);
  if (from > to) return [];
  const pages: number[] = [];
  for (let page = Math.floor(from / PAGE_SIZE); page <= Math.floor(to / PAGE_SIZE); page++) pages.push(page);
  return pages;
}
