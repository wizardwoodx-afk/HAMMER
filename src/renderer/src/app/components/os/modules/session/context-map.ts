/* ============================================================================
   SESSION · CONTEXT MAP — the arithmetic behind the Context pane
   ----------------------------------------------------------------------------
   Pure functions: where each tile goes, and how a long run of messages folds
   into a readable number of bars. Nothing here knows about React.
   ========================================================================= */

import type { ContextBreakdownCategoryId, ContextBreakdownPoint } from "@shared/types";

export interface MapTile<T> {
  item: T;
  /** percent of the map's width and height */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A squarified treemap: every tile's area is its share, and rows are cut so
 * tiles stay as close to square as the map's shape allows. `aspect` is the
 * map's width divided by its height.
 */
export function layoutMap<T>(
  items: readonly T[],
  sizeOf: (item: T) => number,
  aspect: number,
): MapTile<T>[] {
  const sorted = items
    .filter((item) => sizeOf(item) > 0)
    .slice()
    .sort((a, b) => sizeOf(b) - sizeOf(a));
  const total = sorted.reduce((sum, item) => sum + sizeOf(item), 0);
  if (total <= 0) return [];

  const W = aspect;
  const H = 1;
  const areaOf = (item: T) => (sizeOf(item) / total) * W * H;
  const tiles: MapTile<T>[] = [];
  let x = 0;
  let y = 0;
  let w = W;
  let h = H;
  let at = 0;

  while (at < sorted.length) {
    const side = Math.min(w, h);
    let row: T[] = [];
    let rowArea = 0;
    let worst = Infinity;
    while (at + row.length < sorted.length) {
      const next = sorted[at + row.length]!;
      const nextRow = [...row, next];
      const nextArea = rowArea + areaOf(next);
      const depth = nextArea / side;
      const nextWorst = Math.max(
        ...nextRow.map((item) => {
          const length = areaOf(item) / depth;
          return Math.max(length / depth, depth / length);
        }),
      );
      if (nextWorst > worst) break;
      row = nextRow;
      rowArea = nextArea;
      worst = nextWorst;
    }
    const depth = rowArea / side;
    let along = 0;
    for (const item of row) {
      const length = areaOf(item) / depth;
      tiles.push(
        w >= h
          ? {
              item,
              left: (x / W) * 100,
              top: ((y + along) / H) * 100,
              width: (depth / W) * 100,
              height: (length / H) * 100,
            }
          : {
              item,
              left: ((x + along) / W) * 100,
              top: (y / H) * 100,
              width: (length / W) * 100,
              height: (depth / H) * 100,
            },
      );
      along += length;
    }
    if (w >= h) {
      x += depth;
      w -= depth;
    } else {
      y += depth;
      h -= depth;
    }
    at += row.length;
  }
  return tiles;
}

export interface TimeBar {
  key: string;
  /** first and last message in the bar */
  from: number;
  to: number;
  added: number;
  total: number;
  category?: ContextBreakdownCategoryId;
}

/**
 * The per-message series as at most `limit` bars. The first bar of an
 * unfolded series carries what was already there before anyone spoke, which
 * is why it is usually the tall one.
 */
export function timeBars(series: readonly ContextBreakdownPoint[], limit = 56): TimeBar[] {
  const size = Math.max(1, Math.ceil(series.length / limit));
  const bars: TimeBar[] = [];
  for (let start = 0; start < series.length; start += size) {
    const group = series.slice(start, start + size);
    const last = group[group.length - 1]!;
    const before = start === 0 ? 0 : series[start - 1]!.tokens;
    const byCategory = new Map<ContextBreakdownCategoryId, number>();
    for (const point of group) {
      if (!point.category) continue;
      byCategory.set(point.category, (byCategory.get(point.category) ?? 0) + (point.added ?? 0));
    }
    const lead = [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0];
    bars.push({
      key: `${group[0]!.index}`,
      from: group[0]!.index,
      to: last.index,
      added: Math.max(0, last.tokens - before),
      total: last.tokens,
      ...(lead ? { category: lead[0] } : {}),
    });
  }
  return bars;
}
